# Pause an account, and go in the person's order: implementation plan (#5904)

> **For agentic workers:** run this plan by docs/joining/phases.md phase 3. Each task is one implementer subagent in its
> own worktree, test-first: a red commit (the failing tests), then a code commit. Steps use checkbox (`- [ ]`) syntax.

**Goal:** an account can be paused, and is then never picked as "next" by any route; "next" is the account whose weekly
limit resets soonest, of those with more than 1% left, the person's list going round from the agent's own deciding a tie
within the hour (Ken's go, 22 Dec, through the PO: Task 8; it replaced "the account after the agent's own in the
person's list, going round").

**Architecture:** the Pause is one `Said<boolean>` field of the account's shared record (`SharedAccount`), merged and
synced as `name` is. The store answers the paused keys of an engine; `nextAccount` takes them, walks the candidates from
after the agent's own key, ranks those left by their weekly reset (Task 8), and every caller passes them. An agent's own named switch or start is refused `paused`; the
person's is not. The Desktop and the phone show `Paused` and offer Pause/Resume.

**Tech stack:** TypeScript daemon and CLI (vitest), Flutter Desktop and phone (flutter_test, gallery goldens).

**Spec:** [2026-12-22-account-pause-and-order-design.md](2026-12-22-account-pause-and-order-design.md). Read it whole
before your task; this plan only adds what the code made concrete.

## Global constraints

- Root `AGENTS.md`, `cli/AGENTS.md`, `desktop/AGENTS.md` (+ `desktop/CLAUDE.md`), the [design doc](../../desktop/design/desktop-design-system.md).
- Copy, exact: menu and sheet **`Pause`** / **`Resume`**; row **`Paused`**; a stopped agent with only paused accounts
  left: **`Others are paused`**; the toggle: **`At a usage limit, agents move to the account whose limit resets
  soonest, and carry on.`**
- Wire: `accounts_update {engine, action: 'pause', id, paused: boolean}`; each `accounts_list` account row gets
  `paused: true` when paused, the field left out otherwise, as each `notHere` entry does; `AccountState` of
  `show: 'none'` gets `paused: true` when only a Pause kept an account from being offered (then with the agent's own
  `resetsAt` and no `to`); a refusal of an agent's ask is `PAUSED` (`SwitchWhy` `'paused'`).
- An agent's request is `by: 'agent'`, the person's `by: 'tap'`. The Harness CLI sets it from `o.caller`
  (`agentClient/switch.ts:157`) and, for `harness new`, from `origin` (`lib/newCommand.ts`). A request without `by` (an
  older CLI) is the person's. As `askByLabel.ts`'s header says, `by` is the client's own word and grants nothing.
- **Nothing on the MacbookPro spawns Codex:** no `npm run test:core`, no e2e run there. Run the touched `*.spec.ts`
  with vitest and the touched Flutter tests; those spawn no engine (`agentClient/accounts.spec.ts` spawns only
  `node src/cli.ts`).
- No edits to the flaky table. No version gate for older computers (spec, "Older computers").
- Every commit carries the builder's `Harness-Agent` trailer.

## Review focus

1. **The agent's own account is paused.** "Next" still starts after it, it is never "next" (it is `from`), and its reset
   still counts for `firstReset`. Test in Task 2 (`rules.spec.ts`).
2. **Two folders with one key** (`sameAs`, a System default that is an added account too). The position of `from` is
   the first candidate with its key; both folders count as paused. Test in Task 2 (`rules.spec.ts`).
3. **An older computer, and a tie.** A record heard without `paused` never clears it, and two Pauses at one `at` end
   `true` on every computer, whatever order they are heard in. Test in Task 1 (`shared.spec.ts`, `store.spec.ts`).
4. **A named switch of an agent that waits for its turn to end, then the person pauses its account.** The switch is
   refused `paused` when it goes (`destination`), and the agent hears `… is paused` (`stillOn`). A tap that was waiting
   still goes. Test in Task 3 (`switcher.spec.ts`).
5. **Pausing the account a stopped agent's row offers.** The row offers the next one right away (the service's
   `update` calls `choices.again()`), and a tap on the old offer is `STALE_OFFER`. Test in Task 2 (`choices.spec.ts`).

---

## Tasks

| # | Task | Depends on | Effort |
|---|---|---|---|
| 1 | The Pause in the shared record, the store and the wire | none | xhigh |
| 2 | "Next" in the person's order, and no pick takes a paused account | 1 | high |
| 3 | An agent's named switch or start on a paused account is refused | 2 | high |
| 4 | `harness accounts` says paused; the guide, the skill and the docs | 2 | high |
| 5 | Desktop: Paused, Pause/Resume, design doc, gallery, click-through | none | high |
| 6 | Phone: Paused and Pause/Resume | none | high |
| 7 | Two computers see the Pause (e2e) | 1, 2, 4 | high |
| 8 | "Next" by the soonest weekly reset (Ken's go, 22 Dec) | 2, 4 | high |

Longest chain: 1 → 2 → 4 → 7. Tasks 5 and 6 start at once, from the wire in Global constraints. Tasks 3 and 4 run side
by side after 2 (no file in common).

---

### Task 1: The Pause in the shared record, the store and the wire

**Files:**
- Modify: `cli/src/accounts/types.ts` (`SharedAccount`), `cli/src/accounts/shared.ts` (`merged`, `sharedAccount`),
  `cli/src/accounts/store.ts` (`AccountStore`, `pause`, `paused`, `forgetOldest`), `cli/src/services/accounts.ts`
  (`update`, `engineShown`)
- Test: `cli/src/accounts/shared.spec.ts`, `cli/src/accounts/store.spec.ts`, `cli/src/accounts/exchange.spec.ts`,
  `cli/src/services/accounts.spec.ts`

**Interfaces (produces):**
- `SharedAccount.paused?: { value: boolean; at: number }`. Left out: never paused.
- `AccountStore.pause(engine: AccountEngine, key: string, paused: boolean): Promise<SharedAccount[]>`: the records it
  changed, for `exchange.send({ shared })`.
- `AccountStore.paused(engine: AccountEngine): ReadonlySet<string>`: the keys whose record says `paused.value === true`.
- The wire in Global constraints. Errors: `INVALID_REQUEST` for a `paused` that is not a boolean, or an account with no
  key; `NOT_FOUND` for no such id.

- [ ] **Step 1: Write the failing tests**
  - `shared.spec.ts`:
    - `a Pause goes by its time, and true wins a tie`: `merged` of `{value:false, at:10}` and `{value:true, at:20}` is
      `true@20`, both ways round; at one `at`, `true`, both ways round.
    - `a record heard without paused keeps the one here, and one heard with it is taken`.
    - `a malformed paused drops the field, not the record`: `sharedFrom` of a valid record with `paused`
      `{value:'yes', at:1}`, with an `at` past `now + AHEAD_MAX_MS`, and with a negative `at`: the record, with no
      `paused`.
  - `store.spec.ts`:
    - `pause sets it, paused lists it, and Resume takes it off`, also after the store is opened again from its file.
    - `pausing System default with no record makes one: the next number, last place, a place time of 0`; `known(engine,
      key)` then answers it.
    - `pausing an account that reads the same is written again, at a later time` (as `rename` is).
    - `a record heard without paused keeps it` (through `hear`), and `hear` answers no change for it.
    - `a Pause counts as a change for forgetOldest`: past `SHARED_MAX`, a record paused last is kept before an older one.
  - `exchange.spec.ts`: `a Pause reaches the other store`, beside the test of a name.
  - `services/accounts.spec.ts`:
    - `accounts_update pause: the list says paused: true, and after Resume the field is left out`; the change is sent
      to the other computers (`exchange.send` with the record).
    - `pause of System default signed in, with no record, makes its record`.
    - `pause with paused not a boolean, or of a folder nobody signed in to, is INVALID_REQUEST; of no such id NOT_FOUND`.

- [ ] **Step 2: Run them, see them fail**
  `cd cli && npx vitest run src/accounts/shared.spec.ts src/accounts/store.spec.ts src/accounts/exchange.spec.ts src/services/accounts.spec.ts`
  Expected: the new tests fail (no `paused`, no `pause`). Commit the red tests.

- [ ] **Step 3: Implement**
  - `merged`: `paused` as `name` is (`later`; one side alone, that one), except that at one `at` `true` wins: `later`'s
    tie rule picks the smaller value, so give `paused` its own tie rule.
  - `sharedAccount`: read `paused` with `said(…, (v): v is boolean => typeof v === 'boolean')`; null drops the field
    only. `exchange.ts` needs no change: what is heard goes through `store.hear` → `sharedFrom` → `merged`.
  - `store.pause`: like `rename`, in `change(accounts, …)`. The record of `{engine, key}` in `draft.accounts` gets
    `paused: { value, at: changeAt(deps.now(), record.paused?.at) }`. With none, it makes one as `setKey` does for a new
    key: `place: { value: max(now, each place + 1), at: 0 }` (as `stand`), `number: nextNumber(draft, engine, now)`,
    pushes it and calls `forgetOldest`. Answers `[record]`.
  - `forgetOldest`'s `changedAt` takes `paused?.at` too.
  - `services/accounts.ts` `update`: `action === 'pause'`: `id` must be text and `paused` a boolean, else `INVALID`;
    the account by `id` in `store.list(engine)`, else `changed = null` (NOT_FOUND); its key is the row's key,
    `whose(account) ?? account.key` (what `engineShown` lists); null is `INVALID`. Then
    `changed = await store.pause(engine, key, paused)`; the rest of `update` (send, `choices.again()`, `toldDials()`,
    `shown`) stays.
  - `engineShown`: `...(key ?? kept) is in store.paused(engine) ? { paused: true } : {}` on each row.

- [ ] **Step 4: Run them, see them pass** (same command). Expected: PASS, and `npm run typecheck` in `cli/` clean.

- [ ] **Step 5: Commit**

---

### Task 2: "Next" in the person's order, and no pick takes a paused account

**Files:**
- Modify: `cli/src/accounts/rules.ts` (`nextAccount`), `cli/src/accounts/types.ts` (`AccountState.paused`),
  `cli/src/accounts/choices.ts` (`work`, `toSignIn`, the "unknown" filter, `hasRoom`), `cli/src/accounts/switcher.ts`
  (`choose`, `destination`'s `no_account`), `cli/src/accounts/labels.ts` (`choice`'s `known` fallback),
  `cli/src/accounts/events.ts` (`shown`'s `next`, line 216), `cli/src/services/accounts.ts` (`startsOn`),
  `cli/src/accounts/lines.ts` (the `none` line)
- Test: `cli/src/accounts/rules.spec.ts`, `choices.spec.ts`, `switcher.spec.ts`, `labels.spec.ts`, `events.spec.ts`,
  `lines.spec.ts`, `cli/src/services/accounts.spec.ts`

**Interfaces:**
- Consumes: `AccountStore.paused(engine)` (Task 1).
- Produces:
  - `nextAccount(from: { key: string | null; model: string | null }, candidates: readonly Candidate[], cooldowns:
    readonly Cooldown[], now: number, paused: ReadonlySet<string>): { to: Account } | { to: null; firstReset: { account:
    Account; until: number } | null; paused?: true }`. `paused` is required, so the compiler finds every caller.
  - `AccountState.paused?: true`, only with `show: 'none'`.
  - `showsRoom` stays exported, with one caller: `hasRoom` in `choices.ts`.

**The callers, checked against the code** (the spec's list is right, and complete): `choose()` (`switcher.ts:987`, which
the automatic move, a tap and `switcher.next` use); `choices.ts` `work` (line 156) and `hasRoom` (line 395);
`labels.ts` `choice` (`afresh` goes through `deps.next` = `switcher.next`; `known` at line 203 calls `nextAccount`);
`startsOn` (`services/accounts.ts:551`); `events.ts:216`. No other caller (`grep -rn nextAccount cli/src`; the
`nextAccount`s in `agentClient/` are other functions). Each passes `store.paused(engine)`; `labels.ts`'s
`LabelDeps.store` Pick gains `'paused'`, and `events.store` (a spread of the store) carries it to `choices` and the
switcher.

- [ ] **Step 1: Write the failing tests**
  - `rules.spec.ts`, `describe('the next account')`, with `next(…)` given a `paused` set (default empty):
    - `is the one after the agent's own, going round`: candidates `a b c d`; from `c` → `d`; from `d` → `a`; from `a`
      → `b`.
    - `a fresh reading lower down no longer goes first`: `[a, b, c(room)]` from `a` → `b`.
    - `starts at the top when the agent's own is not listed, or not known`.
    - `finds the agent's own by whose the folder was when it is signed out` (`identity.state !== 'in'`: `account.key`).
    - `skips a paused one`; `with only paused ones left: none, and paused` (`{ to: null, firstReset, paused: true }`);
      `a paused one at its limit anyway says nothing of a Pause` (no `paused`).
    - `firstReset leaves paused ones out, and the agent's own counts, paused or not`.
    - `two folders with one key: the first is the agent's place, and both are paused` (Review focus 2).
    - The tests that asserted "room first" (`a reading with room, 59 or 60 minutes old, goes before none`, `one 61
      minutes old is as none`, `a reading of no window is as none`, `an old reading whose windows have all reset
      since…`, `…one window reset and the other not…`, `a spent window that named no reset…`, `a window that is not in
      the reading…`) become `describe('showsRoom')` tests of the same readings, which `hasRoom` still uses. Nothing
      asserts a preference any more.
  - `choices.spec.ts`:
    - `the row offers the one after the agent's own, not the one with a fresh reading`.
    - `a paused account is not offered, nor offered to sign in to, nor waited on as one that may have room`: three cases
      for `next`, `toSignIn` (a folder signed out, and an account signed in elsewhere) and the "unknown" filter.
    - `with only paused ones left: none with paused: true, and allLimited is not called`.
    - `Codex has room leaves out a paused Codex account`, and `Codex has room by any free account, not only the first`.
    - `pausing the offered account offers the next one at again()` (Review focus 5).
  - `switcher.spec.ts`:
    - `an automatic move goes to the one after its own, skipping a paused one`; `so does a tap`.
    - `choose goes on in order when the one chosen reads spent`.
    - `with only paused ones left, an automatic move ends none, with paused: true on the row`.
  - `labels.spec.ts`: `--next skips a paused account, asked afresh and from what is known` (both `afresh` and the
    `late` fallback).
  - `events.spec.ts`: `a limit's next skips a paused account`.
  - `services/accounts.spec.ts`: `new agents start on the next unpaused account when the one in use is at its limit`.
  - `lines.spec.ts`: `none with paused: "<from> hit its limit (resets …) · Others are paused"`, as the dial says it.

- [ ] **Step 2: Run them, see them fail**
  `cd cli && npx vitest run src/accounts/rules.spec.ts src/accounts/choices.spec.ts src/accounts/switcher.spec.ts src/accounts/labels.spec.ts src/accounts/events.spec.ts src/accounts/lines.spec.ts src/services/accounts.spec.ts`
  Commit the red tests.

- [ ] **Step 3: Implement**
  - `nextAccount`: the key of a candidate is `identity.key` when signed in, else `account.key`. `start` is the first
    index whose key is `from.key` (none, or `from.key` null: -1). Walk `candidates.slice(start + 1)` then
    `candidates.slice(0, start + 1)`. Per candidate, as today, except: one whose key is paused and isn't `from.key` is
    skipped before its limit is read (so it gives no `firstReset`), and noted when it is signed in, at no limit and not
    `from`. Take the first left, with no room preference. None: `{ to: null, firstReset, ...(noted ? { paused: true } : {}) }`.
    Update its doc comment.
  - `choices.ts` `work`: pass `store.paused(engine)`; `isOut(other)` is also true for a paused key, which covers
    `toSignIn`'s `may` and the "unknown" filter. The `none` state takes `...(next.paused ? { paused: true } : {})`, and
    `allLimited` is not told when it has it.
  - `hasRoom(candidates, cooldowns, now, paused)`: whether any candidate signed in, not paused, at no limit
    (`blocked(key, null, [...cooldowns, ...fromReading(…).cool], now)` null) `showsRoom(windows ?? [], null, now)`. It no
    longer calls `nextAccount`.
  - `switcher.ts` `choose`: `store.paused(engine)`, read in the loop. `destination`'s `no_account` state takes
    `paused: true` from `next.paused`.
  - `labels.ts`, `events.ts`, `startsOn`: pass `store.paused(engine)`.
  - `lines.ts`: `show === 'none'` with `paused`: `${limit(from)} · Others are paused`.

- [ ] **Step 4: Run them, see them pass** (same command), then the whole accounts folder, which spawns nothing:
  `cd cli && npx vitest run src/accounts src/services/accounts.spec.ts src/agentClient`. Fix any old test that assumed
  "room first", by the person's order. `npm run typecheck` clean.

- [ ] **Step 5: Commit**

---

### Task 3: An agent's named switch or start on a paused account is refused

**Files:**
- Modify: `cli/src/accounts/types.ts` (`SwitchWhy` gains `'paused'`), `cli/src/accounts/switcher.ts` (`fits`, `check`,
  `takesNew`, `destination`), `cli/src/accounts/askByLabel.ts` (`ask`, `start`, `REASONS`), `cli/src/services/accounts.ts`
  (`pick`), `cli/src/accounts/lines.ts` (`refused.paused`), `cli/src/agentClient/accountEvents.ts` (`WHY`),
  `cli/src/agentClient/agentAccounts.ts` (`WHY`), `cli/src/agentClient/switch.ts` (`LABEL_REFUSALS.PAUSED`),
  `cli/src/agentClient/accountInUse.ts` (`accountByLabel`), `cli/src/lib/newCommand.ts` (line 742)
- Test: `cli/src/accounts/switcher.spec.ts`, `askByLabel.spec.ts`, `lines.spec.ts`, `cli/src/agentClient/switch.spec.ts`,
  `cli/src/agentClient/accountInUse.spec.ts`, `cli/src/lib/newCommand.spec.ts`,
  `cli/src/agentClient/accountEvents.spec.ts`

**Where it really lives** (checked): an agent's `harness switch --account` / `harness_switch` is `accounts_switch {
agentId, label, by }` → `askByLabel.answer` → `switcher.check` → `fits`, then `switcher.ask({ by, named: true })` →
`destination` → `fits` again. `harness new --account` / `harness_start` is `accounts_list { labels, engine, start }` →
`askByLabel.start` → `switcher.takesNew` → `fits`, and **carries no `by` today**. The person's Use (`accounts_update
use`) and pick (`accounts_switch { agentId, to }` → `pick`) never consult a Pause.

**Interfaces:**
- Consumes: `AccountStore.paused` (Task 1); Task 2's `switcher.ts` and `lines.ts`.
- Produces: `check(row, to, mayEnd, by: SwitchBy)`, `takesNew(to, by: SwitchBy)`, `fits(id, from, engine, back, by)`;
  `accounts_list { labels: true, engine, start, by?: 'agent' | 'tap' }`; `accountByLabel(…, { …, by })`; refusal code
  `PAUSED`.

- [ ] **Step 1: Write the failing tests**
  - `switcher.spec.ts`: `check of a paused account: paused for an agent, nothing for the person`; `takesNew the same`;
    `an agent's named switch that waits for its turn, its account paused meanwhile, is refused paused and the agent is
    told "<label> is paused"` (Review focus 4); `a tap's named switch to a paused account goes`.
  - `askByLabel.spec.ts`: `an agent's switch by label to a paused account: PAUSED, nothing queued`; `the same by tap
    goes`; `start with by agent: PAUSED; by tap or with no by: the folder`; `start with a by of another word is
    INVALID_REQUEST`.
  - `lines.spec.ts`: `refused paused: "<to> is paused"`.
  - `switch.spec.ts`: `PAUSED says "<to> is paused. Choose another account: harness accounts"` and its exit code is
    the one `NO_ROOM` has.
  - `accountInUse.spec.ts` and `newCommand.spec.ts`: `an agent's harness new --account sends by: agent, the person's
    by: tap`; `PAUSED is refused with its line and nothing starts`.
  - `accountEvents.spec.ts`: `not switched: <to> is paused, still on <from>`.

- [ ] **Step 2: Run them, see them fail**
  `cd cli && npx vitest run src/accounts/switcher.spec.ts src/accounts/askByLabel.spec.ts src/accounts/lines.spec.ts src/agentClient/switch.spec.ts src/agentClient/accountEvents.spec.ts src/agentClient/accountInUse.spec.ts src/lib/newCommand.spec.ts`
  Commit the red tests.

- [ ] **Step 3: Implement**
  - `fits`: after the identity checks, `by === 'agent' && store.paused(engine).has(identity.key)` → `{ why: 'paused' }`,
    before the limit. `check` and `takesNew` pass their `by`; `destination` passes `job.record.by`.
  - `askByLabel`: `ask` passes its `by` to `check`; `start` reads `by` (undefined → `'tap'`; another value →
    `INVALID`) and passes it to `takesNew`. `REASONS.paused = (to) => \`${to} is paused\``. Its header says `start`
    takes `by` as `answer` does.
  - `services/accounts.ts` `pick`: `switcher.check(row, account, mayEnd, 'tap')`.
  - `lines.ts` `refused.paused: (_, to) => \`${to || 'The other account'} is paused\``.
  - `accountEvents.ts` `WHY.paused: ({ to }) => \`${to ?? 'the other account'} is paused\``; `agentAccounts.ts`
    `WHY.paused: true`.
  - `switch.ts` `LABEL_REFUSALS.PAUSED: ({ to, env }) => to && \`${to} is paused. Choose another account: ${step(env, 'accounts')}\``
    (`REFUSALS` spreads it, as `Uppercase<SwitchWhy>` now needs).
  - `accountByLabel` takes `by` and sends it with `start`; `newCommand.ts` passes `by: origin ? 'agent' : 'tap'`.
  - The Desktop and the phone are not told of `'paused'`: a row whose `why` they don't know shows nothing
    (`AgentAccountState.read`), and the refusal is the agent's to hear.

- [ ] **Step 4: Run them, see them pass** (same command), then `npx vitest run src/accounts src/agentClient src/lib/newCommand.spec.ts`
  and `npm run typecheck`.

- [ ] **Step 5: Commit**

---

### Task 4: `harness accounts` says paused; the guide, the skill and the docs

**Files:**
- Modify: `cli/src/accounts/labels.ts` (`LabelledAccount.paused`, `labelled`, `next`'s answer), `cli/src/agentClient/accounts.ts`
  (`accountIn`, `leftOf`, `firstReset`, `nextStep`, `--next` lines, `GUIDE`), `plugins/harness/skills/harness/SKILL.md`,
  the plugins' `plugin.json` files (by `npm run plugin-versions`), `docs/cli.md`
- Test: `cli/src/accounts/labels.spec.ts`, `cli/src/agentClient/accounts.spec.ts`

**Interfaces:**
- Consumes: `AccountStore.paused`, `nextAccount`'s `paused` (Task 2).
- Produces: `LabelledAccount.paused?: true`; the labels `next` answer gets `paused: true` when `nextAccount` said so;
  `harness accounts --json` rows `paused: true`, `--next --json` `paused: true`.

- [ ] **Step 1: Write the failing tests**
  - `labels.spec.ts`: `a paused account is listed with paused: true, the field left out otherwise`; `next with only
    paused ones left answers paused: true`.
  - `agentClient/accounts.spec.ts`:
    - `harness accounts says paused first on a paused account's line`: `    Work   paused · 5h 35% used, …`; `--json` has
      `paused: true`.
    - `--next with only paused ones left says "No Claude account to go to on <machine>: the others are paused." and
      exits 1`, then the first reset if there is one; `--json` has `paused: true`.
    - `the step for a stopped harness leaves paused accounts out of "every account is at its limit"` (`firstReset`
      skips paused accounts; with one paused, the tell is `every Claude account that isn't paused is at its limit, first
      reset …`).
    - The existing `SKILL.md has the guide` test (line 600) stays and holds the new line.

- [ ] **Step 2: Run them, see them fail**
  `cd cli && npx vitest run src/accounts/labels.spec.ts src/agentClient/accounts.spec.ts`. Commit the red tests.

- [ ] **Step 3: Implement**
  - `labels.ts`: `LabelDeps.store` Pick has `'paused'`; `labelled` adds `paused: true` for a paused key; `next` adds
    `...(found.to === null && found.paused ? { paused: true } : {})`.
  - `agentClient/accounts.ts`: `accountIn` reads `paused: its.paused === true` (left out when false, in `--json` too);
    `leftOf` begins with `paused`; `--next` and `nextStep` as tested.
  - `GUIDE`, a new line after `Every account spent:`, column-aligned as the others:
    `Paused:               harness accounts says paused. The person keeps it for other work: never choose it.`
    Copy it into `SKILL.md`'s block, then `cd cli && npm run plugin-versions` (`claudePluginBundle.spec.ts` fails
    until the `plugin.json` versions follow).
  - `docs/cli.md`: `--account`'s table gains `| PAUSED | An agent asked for an account the person paused | 5 |` (the
    exit Task 3 gives); `harness accounts`' JSON gains `"paused"?` on an account and on `--next`; "At a usage limit"
    says the next account is the one after the agent's own in the person's order, going round, signed in, not paused
    and at no limit; "Linked computers" adds the Pause to what is the same on each; the `accounts.json` row adds "and
    whether it is paused".

- [ ] **Step 4: Run them, see them pass**, then `npx vitest run src/agentClient src/devices/claudePluginBundle.spec.ts src/accounts/labels.spec.ts`
  and `cd ../website && npx vitest run scripts/agents-site.spec.ts` (SKILL.md is a listing file).

- [ ] **Step 5: Commit**

---

### Task 5: Desktop: Paused, Pause/Resume, design doc, gallery, click-through

**Files:**
- Modify: `desktop/lib/accounts/accounts_models.dart` (`EngineAccount.paused`, `pausedAs`, its reader;
  `AgentAccountState.paused`), `desktop/lib/accounts/accounts_controller.dart` (`pause`, `_Pause`, `_Change._said`),
  `desktop/lib/accounts/account_lines.dart` (`kPause`, `kResume`, `kPaused`, `kOthersPaused`; the `none` line;
  `limitNeed`), `desktop/lib/settings/sections/accounts/account_menu.dart` (`onPause`),
  `desktop/lib/settings/sections/accounts/computer_accounts.dart` (`AccountMenuSlot` gains `VoidCallback? onPause`),
  `desktop/lib/settings/sections/accounts/accounts_screen.dart` (`_menu`), `desktop/lib/settings/sections/accounts/account_row.dart`
  (detail line), `desktop/lib/settings/experimental_features.dart` (`switchAccounts` description),
  `desktop/design/desktop-design-system.md`, `desktop/test/elements_gallery_test.dart`,
  `desktop/test/goldens/elements/accounts-{light,dark}.png`, `desktop/test/goldens/elements/account-note-{light,dark}.png`
- Test: `desktop/test/accounts_actions_test.dart`, `desktop/test/accounts_controller_test.dart`,
  `desktop/test/account_lines_test.dart`, `desktop/test/agent_account_state_test.dart`,
  `desktop/test/accounts_automatic_test.dart` (its copy constant, line 25)

**Interfaces:** consumes only the wire in Global constraints (no CLI task needed; tests use the fake services).

- [ ] **Step 1: Write the failing tests**
  - `accounts_actions_test.dart`, `testWidgets('Pause and Resume from the menu: the row says Paused, and then does
    not')`: open ⋯ on an added account, tap `Pause`; `accounts_update` was sent `{engine, action: 'pause', id, paused:
    true}`; the row says `Paused`; open ⋯, the menu says `Resume`, tap it; `paused: false` sent; `Paused` is gone. Also
    System default signed in and in use: its ⋯ is there and has `Pause` (no `Rename`).
  - Same file: `a refused Pause goes back, and says why under the engine's rows`.
  - The keyboard test `an account moves by its menu as by its handle, by keys too` now counts `Use, Rename, Pause,
    Sign in again, Move up, Move down` (one more arrow down each).
  - `accounts_controller_test.dart`: `a Pause shows on every computer that has the account until each says it`
    (as the rename test does).
  - `account_lines_test.dart`: `none with paused: "<from> hit its limit · resets … · Others are paused"`;
    `limitNeed` of it is the agent's own limit line, not "Every … hit its limit".
  - `agent_account_state_test.dart`: `paused: true` is read on `none`.
  - `accounts_automatic_test.dart`: the new toggle copy.
  Run: `cd desktop && flutter test --no-pub test/accounts_actions_test.dart test/accounts_controller_test.dart test/account_lines_test.dart test/agent_account_state_test.dart test/accounts_automatic_test.dart`
  Expected: the new ones fail. Commit the red tests.

- [ ] **Step 2: Implement**
  - Model: `paused` from `value['paused'] == true`, copied by `_with`; `pausedAs(bool)`.
  - Controller: `Future<String?> pause(String machineId, EngineAccount account, bool paused)` through `_update` with
    `_Pause(machineId, account, paused, asked)`: `target => (engine, 'pause', account.key ?? (machineId, account.id))`;
    `shownIn` sets `pausedAs(paused)` on every row with the account's key (and the row itself on `machineId`). `_said`
    adds each account's `paused`.
  - Menu: `Pause`/`Resume` (by `account.paused`) after `Rename`, offered when `account.key != null`, System default's
    too. `computer_accounts.dart` builds `onPause` with `_change(widget.accounts.pause(computer.id, account, !account.paused))`
    as it does `onUse`, so a refusal shows as Use's does. `accounts_screen.dart` `_menu` is null only when both `onUse`
    and `onPause` are null for System default.
  - Row: `detail` is `[if (account.paused) kPaused, ?identityLine(account)].join(' · ')`, null when empty.
  - Lines: `AgentAccountShow.none` with `state.paused`: `[limit, kOthersPaused].join(' · ')` (`limit` carries the
    reset); `limitNeed` of it: `_hitLimit(choice.from)`.
  - Toggle description: the exact copy in Global constraints.
  - Design doc: Account row (`:1250`) says a paused one says `Paused` first under its name; the toggle's copy
    (`:1271`); the menu paragraph (`:1282`): `Pause` after `Rename`, `Resume` once paused, System default's is `Use`
    and `Pause`; and the agent's note: with only paused accounts left it says `Others are paused`.
  - Gallery: `_account(…, paused: true)` on `spare`, and the `accounts` title says "one paused"; `_accountStates` gets a
    `none` that is `paused`, and the `account-note` title says so.

- [ ] **Step 3: Make the images, then check them**
  `cd desktop && flutter test --no-pub --update-goldens test/elements_gallery_test.dart` on this Mac; look at the four
  images; then run it without `--update-goldens`. Only `accounts-{light,dark}.png` and `account-note-{light,dark}.png`
  change; any other changed image means the fixture leaked into another section. CI compares them on macOS, Linux and
  Windows with words left out and at most 38 other pixels apart (design doc, "Elements gallery"), so images made on
  macOS are the ones to commit.

- [ ] **Step 4: Run the tests, see them pass** (Step 1's command, plus `test/accounts_section_test.dart
  test/account_note_test.dart test/elements_gallery_test.dart`), and `flutter analyze` clean.

- [ ] **Step 5: Commit**

---

### Task 6: Phone: Paused and Pause/Resume

**Files:**
- Modify: `mobile/lib/accounts/accounts_models.dart` (`EngineAccount.paused`, `pausedAs`; `AgentAccountState.paused`),
  `mobile/lib/accounts/accounts_controller.dart` (`pause`; `_Change._said` adds `paused`),
  `mobile/lib/accounts/account_lines.dart` (`kPause`, `kResume`, `kPaused`, `kOthersPaused`; the `none` line),
  `mobile/lib/phone/accounts_page.dart` (row detail, sheet)
- Test: `mobile/test/accounts_page_test.dart`, `mobile/test/accounts_controller_test.dart`,
  `mobile/test/account_lines_test.dart`, `mobile/test/agent_account_state_test.dart`,
  `mobile/test/accounts_list_fixture.dart` (`accountJson(…, paused: true)`)

**Interfaces:** consumes only the wire in Global constraints.

- [ ] **Step 1: Write the failing tests**
  - `accounts_page_test.dart`, `testWidgets('a paused account says Paused, and its sheet offers Resume; a tap on Pause
    sends it')`: a list with `paused: true` on one account: its row's detail starts `Paused`; a tap opens the sheet with
    `Resume` after `Rename`; another, unpaused, offers `Pause`; tapping it sends `accounts_update {engine, action:
    'pause', id, paused: true}`; System default signed in offers `Pause` too.
  - `only what can be done is offered` (line 325) now expects `Pause` where the account has a key.
  - `accounts_controller_test.dart`: `a Pause is one request, and shows on every computer that has the account until
    each says it`.
  - `account_lines_test.dart`: `none with paused` as on the Desktop. `agent_account_state_test.dart`: `paused` is read.
  Run: `cd mobile && flutter test --no-pub test/accounts_page_test.dart test/accounts_controller_test.dart test/account_lines_test.dart test/agent_account_state_test.dart`
  Commit the red tests.

- [ ] **Step 2: Implement**
  - `pause(machineId, account, paused)` through `_change(…, {'action': 'pause', 'id': account.id, 'paused': paused},
    target: ('pause', account.key ?? (machineId, account.id)), …)`, setting `pausedAs(paused)` on every row with that
    key, as `rename` does names.
  - Row: `detail: [if (account.paused) kPaused, ?usageLine(…)].join(' · ')`, null when empty.
  - Sheet: `Pause` or `Resume` (`LucideIcons.pause300` / `LucideIcons.play300`) after `Rename`, when
    `account.key != null`, System default's too (outside the `!isDefault` block).
  - `none` with `paused` as on the Desktop.

- [ ] **Step 3: Run them, see them pass** (same command) and `flutter analyze` in `mobile/`.

- [ ] **Step 4: Commit**

---

### Task 7: Two computers see the Pause (e2e)

**Files:**
- Modify: `cli/e2e/accountsFleet.e2e.ts` (one new `it`)

**Interfaces:** consumes the wire (Task 1), the order and pause in "next" (Task 2), `harness accounts`' `paused`
(Task 4).

This task adds a test only, in one commit. **It is never run on the MacbookPro.** It runs in PR CI's `linux-e2e`, which
runs the e2e files a PR changes. It spawns no real Codex: `start()` writes `fakeEngineShim` binaries named `claude` and
`codex` into each daemon's `binDir`, and the daemons may run the fake `codex` to read Codex's System default.

- [ ] **Step 1: Write the test** `it('a Pause on one is on both, and next skips it there; Resume takes it back')`:
  - `start()`; sign B's System default out (`rmSync(join(b.daemon.env.HOME!, '.claude', 'fake-account.json'))`, as the
    tests at line 346 do), because System default always comes first, and `--next` for a new agent starts at the top.
  - A adds `work`, renames it `Work`; B adds `work`, then `home`, and renames `home` `Home`. On B the order is System
    default, Work, Home.
  - B: `harness(b, ['accounts', '--next', 'claude', '--json'])` → `next.label === 'Work'`.
  - A: `a.update('pause', { id: (await a.of('work'))!.id, paused: true })`.
  - `until('B to hear the Pause', async () => (await b.of('work'))?.paused === true)`: B's `accounts_list`, as the
    phone reads it from B.
  - B's `--next` → `Home`. B's `harness accounts --json` has Work with `paused: true`.
  - A resumes it: on B, Work's row has no `paused`, and `--next` is `Work` again.
  - Neither daemon's log matches `PRIVATE`.
- [ ] **Step 2: Commit.** Its run is in Verification.

---

### Task 8: "Next" by the soonest weekly reset (CLI)

Ken's go (22 Dec, through the PO, the last comment of #5904), folded into this branch before it merges, so "next"
changes once. It replaces Task 2's "the first one left in the person's order" for every next: the automatic move and a
tap's offer (`choose()`), the stopped agent's offer (`choices.ts`), `harness accounts --next` (`labels.ts`), new agents at
a limit (`startsOn`) and the limit event's `next` (`events.ts`). All go through `nextAccount`, which stays the one
function. The rule and the builder's calls are in the spec, "Picking the next account". The Desktop's and the phone's
Settings line is another task.

**Files:**
- Modify: `cli/src/accounts/rules.ts` (`nextAccount`, `hasLeft`, `weekEnds`), `cli/src/accounts/switcher.ts` (`choose`'s
  comment), `cli/src/agentClient/accounts.ts` (`GUIDE`), `plugins/harness/skills/harness/SKILL.md`, the plugins'
  `plugin.json` (by `npm run plugin-versions`), `docs/cli.md`, this plan and the spec.
- Test: `cli/src/accounts/rules.spec.ts`, `switcher.spec.ts`, `choices.spec.ts`, `labels.spec.ts`, `events.spec.ts`.

- [x] **Step 1: The failing tests** (one red commit):
  - `rules.spec.ts`, `describe('the one whose week resets soonest (#5904)')`: of two with room, the one later in order
    whose week resets sooner goes first; one with 1% left of a window (99%, 99.5% used) is skipped, one with 2% (98%,
    98.9%) is not; 1% left of a model's week skips it for an agent on that model alone; a window down to its last 1%
    whose reset has passed is full again; weeks within the hour after the soonest go by order (59 minutes is a tie, 60
    is not); a tie goes round from after the agent's own; one with no weekly reset ahead known (no reading, no week, a
    week with no reset, a week already reset) comes last; never the agent's own; with only ones at 1% left, none, and
    `firstReset` is the first of those at a limit to reset, or of those at 1% to have more than 1% back.
  - `switcher.spec.ts`: an automatic move, and a tap on it, go to the one later in order whose week resets soonest;
    `choose` reads the soonest again and, spent or down to 1%, goes on to the one whose week resets next.
  - `choices.spec.ts`: the row offers the one later in order whose week resets soonest; the row skips one with 1% left.
  - `labels.spec.ts`: `--next` is the one whose week resets soonest, asked afresh and from what is known.
  - `events.spec.ts`: a limit's `next` is the one whose week resets soonest, later in the person's order.
  - Changed: `rules.spec.ts` `a fresh reading lower down no longer goes first` is gone (its case, a known week before an
    unknown one, is now the opposite answer and is the "no weekly reset known comes last" test); `starts at the top when
    the agent's own is not listed, or not known` gives both candidates the same reading, as a reading with a week now
    puts one ahead.
- [x] **Step 2: The code.** `nextAccount` keeps its walk, gathers those left (not `from`, more than 1% left of each window
  that concerns the agent, `untilOf` for a window's reset) with their week's reset (Infinity: none ahead known), and
  takes the first whose week resets less than an hour after the soonest. With none, `firstReset` also counts one down to
  its last 1% at the last reset of its windows at 99% or more, so the row looks again when it is back.
- [x] **Step 3: The words.** The guide's and the skill's "An agent at a limit" line says that with Switch accounts
  automatically on, an agent moves to the account whose limit resets soonest and carries on, and that `--next` names
  that account; "Several agents" keeps its advice. `docs/cli.md`: `--next` is picked as at a usage limit, and "At a
  usage limit" says the rule.
- **The e2e files:** no assertion changes. Every account reading the e2e harness gives an account that could be next
  has no weekly window (`AccountsDaemon.spend` and the files' own `reported`/`codexAccount` write only the 5-hour one), so
  the weekly reset of each is unknown and the person's order decides, as before; and no e2e reading is between 99% and
  100%. `accountsFleet.e2e.ts`'s only weekly readings (`one account on both`) assert no next.
- Checks (MacbookPro, nothing that spawns Codex): `npm run typecheck`; `npx vitest run src/accounts src/agentClient
  src/services/accounts.spec.ts --exclude src/accounts/folders.spec.ts` (the 10 known Mac failures of the Node 24.3.0
  `rmSync` of a link in `setup.spec`, `switcher.spec`, `watch.spec` aside).

---

## Verification

**PR CI** (one automatic run, never another): CLI unit specs; `linux-e2e` on `cli/e2e/accountsFleet.e2e.ts` (Task 7:
the two-daemon check, against the e2e harness's fake relay and backend, `harness/fleet.ts`, with fake engines and test
identities only); the Desktop tests and the elements gallery, compared on macOS, Linux and Windows; the phone tests;
`website/scripts/agents-site.spec.ts` (SKILL.md is a listing file).

**What PR CI does not run, for this branch:**
- **The full CLI end-to-end suite**, once on the final head: **Actions → CLI end to end → Run workflow** on the branch.
  "Next" changes for every switch, and `accounts.e2e.ts`, `accountSwitch*.e2e.ts`, `accountTools.e2e.ts`,
  `dialAccounts.e2e.ts` and `sharedMachines.e2e.ts` read it but are not changed here, so PR CI won't run them. It runs on
  GitHub, never on the MacbookPro.
- **Local gates:** `python3 scripts/local-checks.py --list` on this branch's paths gives `cli-core` alone
  (`cd cli && npm run test:core`, macOS), because `cli/src/services/accounts.ts` changes. The other touched paths
  (`cli/src/accounts/`, `cli/src/agentClient/`, `cli/src/lib/newCommand.ts`, `desktop/`, `mobile/`, `plugins/`, `docs/`)
  add none. `test:core` spawns Codex, so it **never runs on the MacbookPro**: it runs on the Mac Studio, on the final
  head, by the tester the leader names, and its receipt goes in the PR.
- **A person's look:** none is required. The Desktop click-through (Task 5) drives the real screen, and the phone's
  widget test drives its page. An optional look at the real Desktop against two isolated local daemons
  ([isolated end-to-end testing](../development.md#isolated-end-to-end-testing)) with test accounts would need a Mac
  with a screen and a tester the leader names; never production.

**Platforms:** the daemon code is the same on macOS, Linux and Windows (unit specs on CI's Linux, `cli-core` on macOS);
the Desktop is tested on all three by CI (the gallery on all three); the phone on CI.
