# Pause an account, and go in the person's order (#5904)

## Why

Automatic switching (#5822) moves an agent at a usage limit to another account. Today the person can't keep an account
out of that, for example one kept for other work. And the account chosen isn't the next one in their list: an account
lower down with a recent reading goes ahead of one higher up. Ken asked for both as part of finishing the accounts model
(22 Dec). The PM approved, with these conditions:
- the automatic move and a by-hand "next account" read one order and one Pause;
- the Pause is the person's alone and the same on every computer, with no second list;
- the design doc and its gallery change;
- the Desktop gets a click-through test, and the phone gets the Pause too.

## Goals

- An account can be **paused**. A paused account is never picked as the next account, by any route:
  - the automatic move;
  - the account a stopped agent's row offers for a tap;
  - `harness accounts next`, an agent's ask;
  - a new agent's account while the account in use is at its limit.
- The pick is the **next account in the person's list, after the account the agent is on, going round**. The list is
  the one Settings ▸ Accounts shows, in the order the person set by dragging or by Move up/down.
- The Pause is the same on every computer and on the phone, and reaches them the way a rename does.
- The row says **Paused**. Pause and Resume are in the row's ⋯ menu on the Desktop and in the row's sheet on the phone.

## Non-goals

- A switch the **person** asks for by name still works on a paused account: Use on the Desktop and the phone, and the
  CLI typed by the person. Only "next" and an agent's own choice keep off it.
- A Pause does not stop or move the agents already on that account. They run on it, and at a limit they go on to the
  next account like any other agent.
- No new order: the existing one is used as it is. A Pause doesn't change where an account stands.
- The phone's add, sign-in, remove and automatic setting stay #5897's.

## Anti-goals

- A second list: Pause and order living in two places, or the automatic move and a tap reading different ones.
- An agent moved onto an account the person paused, by any route that picks "next".
- A Pause lost or flipped back by an older computer that doesn't know the field.

## Decisions (the leader, with the PM: 1A and 2A)

1. **The Pause is stored in the account's shared record**, `SharedAccount` (`cli/src/accounts/types.ts:84`), beside
   `name`, `place` and `number`. It is the same on every computer through `accounts_sync`, as name and order already
   are, and the phone reads it from its computer. There is no backend change and no list of accounts on the backend.
2. **"Next" starts after the account the agent is on, and goes round** the list, ending with the accounts above it.
3. **Agents keep off a paused account too** (1A of the second round). `harness accounts`, its `--json` and
   `harness_accounts` over MCP show "paused" beside the account, and the agents' guide (`GUIDE` in
   `cli/src/agentClient/accounts.ts`, and the plugin's SKILL.md where it says the same) says not to choose it. A
   switch or a new agent on a paused account by name, asked by an agent, is refused with the reason `paused`.
4. **Pausing a System default with no shared record creates its record** (2A of the second round). It takes the next
   "Account N" number, as an added account does, and other computers then know it by name: their "signed in on another
   computer" list (`notHere`) can show it, with `paused: true` when it is paused. The Pause stays one field in one
   record.

## Approaches considered

- Storage: on the backend beside `switch_accounts` (B). Rejected: the backend would keep a per-person list of account
  keys, a new store of data, and a second place an account lives, apart from its order.
- Next: from the top of the list each time, as a priority (B). Rejected: System default always stands first and can't
  be moved, so it would always be tried first, and the person couldn't put it last.

## Design

### The record

- `SharedAccount` gets an optional `paused?: Said<boolean>`. A record with no `paused` was never paused.
  - `merged()` (`shared.ts:24`) keeps the later of two, as it does for `name`. When only one side has it, that one is
    kept. At the same moment, `true` wins, so every computer picks the same.
  - `sharedAccount()` (`shared.ts:116`) reads it with the same bounds as the other fields. A malformed `paused` drops
    only that field: the record stays, as if no Pause had been heard.
- **An older computer** drops a field it doesn't know when it merges and sends its own record. On a newer computer, a
  record heard without `paused` keeps the one it has, so the Pause is never lost. The builder checks this path in
  `exchange.ts`, and a test proves it.
- The record is keyed by `{engine, key}`, so the Pause follows **the account**, not the folder. Signing a folder in to
  another account doesn't carry the Pause over. A folder signed out has no key, so it has no Pause, and it isn't picked
  anyway.

### Store and wire

- `store.pause(engine, key, paused)` sets the field. For a System default whose account has no record yet, it first
  makes one, as adding an account does (the next place and number), with the time given by `changeAt`. `store.paused(engine)` returns
  the paused keys. Both work as `rename` and `order` do, and the change goes out through `exchange.send({shared})`.
- `accounts_update {engine, action: 'pause', id, paused: boolean}`. The account is found by `id`, and its key is the
  signed-in key, as the list shows it. An account with no key is `INVALID`.
- `accounts_list`: each account row gets `paused: true` when it is paused. The field is left out otherwise, so older
  clients read the same.

### Picking the next account

- `nextAccount` (`rules.ts:77`) takes the paused keys and the list order:
  - It walks the candidates **starting after `from.key`'s position and going round**. When `from.key` isn't in the
    list, or is null, it starts at the top.
  - It skips any candidate that is paused, not signed in, at a known limit, or is `from` itself (as today).
  - It takes **the first one left**, with no preference for a fresh reading. The "shows room first" step goes; `showsRoom`
    stays only where something else still uses it.
  - `firstReset` comes from accounts that aren't paused. `from`'s own account still counts, since the agent can wait on
    it.
- `choose()` (`switcher.ts:987`) keeps its loop. It reads the chosen account afresh, and if that one shows it is spent,
  goes on to the next in order. That covers an account whose reading was old.
- Every caller passes the paused keys from one place, the store:
  - `choose()`, which the automatic move and a tap use;
  - the choice shown on a stopped agent's row (`choices.ts`);
  - `labels.ts` `next()` and its fallback (`harness accounts next`);
  - `startsOn` (`services/accounts.ts:546`), for new agents;
  - the `next` of an agent's limit event (`events.ts:216`), which `harness accounts` shows.
- The other parts of the choice skip paused accounts too: `toSignIn` (`choices.ts:194`), the "unknown" accounts that
  might have room, and the "Codex has room" hint (`hasRoom`). Every account the person paused is then out of every
  "next".
- `fits()`, for a named switch, ignores the Pause when the person asks (`by: 'tap'`), and refuses with `paused`
  (a new `SwitchWhy`) when an agent asks (`by: 'agent'`). `harness new --account <label>` from an agent is refused the
  same way. An agent's ask is the agent CLI's request (`agentClient`); what the person types runs as the person's.
  How each request says who asked is checked against the code in the plan.
- **Only paused accounts are left** (builder's call): a stopped agent's row no longer reads as "every account at its
  limit". The `none` state gets `paused: true` when an unpaused account would have been offered, or a sign-in or an
  account that may have room, had none been paused. It then carries the agent's own reset and no `to`, as its line
  names its own limit. The row then says "<account> hit its limit (resets …) · Others are paused" on the dial, the
  Desktop and the phone. The `all_limited` notice and count are not sent for it. A switch an agent asked for that is
  refused as `paused` shows the row's choice, the next account, where there is one; alone it says "<account> is
  paused" with Not now.

### The Desktop

- **Row:** a paused account's row shows **Paused** in the row's secondary text, the way the design doc styles a row's
  state.
  - The button name in the menu: **Pause**, or **Resume** when paused.
  - Copy for the row: "Paused".
- **Menu:** `AccountMenu` (`account_menu.dart:21`) gets Pause or Resume for an account with a key, System default's
  too. It goes after Rename. The controller sends `accounts_update` `pause`.
- **The automatic toggle's** description says that paused accounts are skipped. The wording follows the design doc,
  for example "Moves agents at a limit to the next account in your list. Paused ones are skipped."
- **Design doc and gallery:** the Account row entry (`desktop-design-system.md:1250`) and the order and menu paragraph
  (`:1282`) say what Pause does and how the row shows it. The gallery's `accounts` section
  (`elements_gallery_test.dart:1541`) adds a paused row, and its goldens are updated.

### The phone

- `mobile/lib/phone/accounts_page.dart`: the row shows **Paused**, and the sheet offers **Pause** or **Resume**, after
  Rename. `mobile/lib/accounts/accounts_controller.dart` sends `accounts_update` `pause`. The model reads `paused`.

## Tests (red first)

- **Rules (`rules.spec.ts`):**
  - the next account is after `from`, going round;
  - an account lower in the list with a fresh reading no longer beats one higher up;
  - a paused account is skipped;
  - `firstReset` leaves paused accounts out;
  - all others paused means no account, so the agent stays.
- **Shared records (`shared.spec.ts`):** `paused` is merged by time, with `true` winning a tie; a record without the
  field keeps the other side's; a malformed one is dropped as a field.
- **Store, exchange and service (`store.spec.ts`, `exchange.spec.ts`, `services/accounts.spec.ts`):**
  - `accounts_update pause` sets the field, and `accounts_list` shows `paused`;
  - `accounts_sync` carries it to a second store;
  - an older peer's record without the field doesn't clear it.
- **Every route skips a paused account:** the automatic move and a tap (`switcher.spec.ts` or `automatic.spec.ts`),
  the row's choice (`choices.spec.ts`), `harness accounts next` (`labels.spec.ts`), new agents (`startsOn`) and the
  limit event's `next` (`events.spec.ts`). A named switch the person asks for still works. An agent's named switch,
  and an agent's `harness new --account`, to a paused account are refused with `paused`. `harness accounts` shows
  "paused".
- **System default:** pausing one with no record makes its record with the next number, and a second computer then
  lists it.
- **Two computers and the phone see the Pause** (the leader's condition). In `cli/e2e/accountsFleet.e2e.ts` (or a
  case beside it), with two daemons:
  - computer A pauses an account;
  - computer B's `accounts_list` shows it as paused, and B's `harness accounts next` skips it;
  - the phone's view of computer B, as the phone reads it, shows it as paused.

  On the phone side, a widget test feeds a list with `paused: true` and checks that the row says Paused and the sheet
  offers Resume. A controller test checks the request sent.
- **Desktop click-through** (`accounts_section_test.dart` or `accounts_actions_test.dart`): open ⋯ on a row, tap
  Pause, see Paused; open ⋯, tap Resume, and Paused is gone. A widget test drives the real screen, as a person does.
- **The gallery's goldens:** updated with the paused row.

## Older computers (builder's call)

A computer on an older CLI keeps the Pause in its records when it hears it, and never loses it (above). But it doesn't
obey it: its own automatic move, row offer and `accounts next` can still pick a paused account until that computer
updates, as the CLI does by itself. A Pause asked of an older computer gets its `INVALID`, which the Desktop and the
phone show as the error they show today. There is no version gate: that would be a second way, for a short window.

## Platforms and other computers

macOS, Linux and Windows run the same daemon code. The Desktop and the phone change. A Pause given on one computer
reaches the others at their next `accounts_sync`. A computer that is off gets it when it next syncs, as with a rename.

## Data

- A boolean with a time in each shared record, at most 64 records per engine (`SHARED_MAX`). It goes only where the
  record already goes: the person's own computers, end to end as today. It carries no content or identifiers beyond
  the account key the record already holds.
- **Measures:** the switch's existing usage counts. A move by `auto` already counts, and the count says nothing of
  which account.

## Left to the builder

- The exact copy of the toggle's description, from the design doc's tone rules.
- Where in the row the Paused label sits, following the design doc.
- Whether `showsRoom` has any caller left once `nextAccount` stops using it. If none, it goes (nothing left behind).
