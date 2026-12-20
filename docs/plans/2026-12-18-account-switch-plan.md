# Several Claude Code and Codex accounts (#5661), parts 2 to 6: Implementation Plan

> **For agentic workers:** run this plan as [phases.md phase 3](../joining/phases.md): each task's failing test is
> committed alone first, then the code that makes it pass. Steps use checkbox (`- [ ]`) syntax.

**Goal:** an agent stopped at its account's usage limit goes on in the same pane and conversation under the person's
next account, by one tap, or by none with the automatic setting on.

**Architecture:** one new service in the edge host, `accounts`, owns the accounts, the cooldowns, the choice and the
switch. It follows agents' rows from the core, reads the typed stop from the transcript's end, and acts through the
local API as the owner's tool. Desktop, phone and dials draw what it answers, and agents ask it through two `harness`
verbs (part 6). The core is changed by part 1 alone; one file here talks to it.

**Tech Stack:** TypeScript (Node 24, vitest 4), Flutter, Prisma on MongoDB, `e2e/harness/` with `fakeEngine.mjs`.

**Spec:** [2026-12-18-account-switch-design.md](2026-12-18-account-switch-design.md), the authority. Paths are under
`cli/` unless they start with another component.

## Global Constraints

- **Commands** run from `cli/` with the managed Node (24.22.3) first on PATH. A spec: `npx
  vitest run <file>`. An e2e: `npx vitest run --config vitest.e2e.config.ts <file>`. Desktop, from `desktop/`: `flutter
  test test/<file>`. Phone, from `mobile/`: `env -u TMUX flutter test test/<file>`.
- **One pull request a part**, each complete: red tests, docs, and the design doc with its gallery, in the same one.
  The weekly guard's line (2.29) is one of its own, as it changes a workflow.
- **No core change.** The only lines in files of `src/architecture.coreFiles.txt` are [these](#lines-in-core-files).
- **No credential** is opened, copied, sent or logged. No email, account id or organization in a log, a count, a fixture
  or a test: made-up names at `example.invalid`. `loginReads.spec.ts` stays green with no exception added.
- **One usage reader, one quota-stop parser** (`services/usage.ts`, `cable/quotaStop.ts`): extended, never doubled.
- **Values:** 32 accounts an engine; `accounts_list` under 20 KB; 64 cooldowns, none over 31 days; an account's name is
  at most 64 characters, and 64 accounts an engine keep their name, place and number; no reset is 5 hours; a reading
  shows room for 60 minutes; an identity stands 60 s; the last 256 KB of a transcript; 3 copies at most; a switch record
  over 1 day old is dropped at start; a dial label is at most 41 bytes; a sign-in lasts 15 minutes; an engine's logout
  is waited for 30 s; a switch waits 30 minutes at most for a turn to end; an agent moves one agent once in 10 minutes
  (6.2); 64 events, none over a day, and 64 asks held at once, 25 s each (6.10).
- **One way to sign in:** `engine_sign_in` (`lib/engineSignIn.ts`), the phone's. Its page, redirect, code and `state` go
  in no log, count or error. Without an account it does exactly what it does today.
- **In the edge host.** `accounts` shares one process, heap and event loop with usage, Agent Messages, the shell
  and twelve more ([services/AGENTS.md](../../cli/src/services/AGENTS.md)); on Windows with the core itself
  (`masterProcess.ts` `masterEnv`). So:
  - **Memory.** The host is restarted past 288 MiB of heap (75% of its 384) or 768 MiB resident. Neither limit is
    raised. A 100 MB transcript or a 200 MB setup adds 64 MiB at most: every file goes through one 1 MiB buffer, one
    file at a time (2.24). Only JSON and TOML files are read whole, 8 MB each at most; a larger one is left out, and the
    log says so by count.
  - **Time.** File work is asynchronous, with `node:fs/promises`. A short state file may be read at once as the service
    starts, as every service does.
  - **Failures.** An error nothing catches ends the whole host. Every promise left to run and every file watch has its
    own catch: one log line, by kind.
  - **Imports.** No zod and no `node:sqlite` binding; types from large modules by `import type`. `src/leanEntry.spec.ts`
    takes the host's services from `SERVICE_HOSTS`, so it fails by itself. The modules under **Consumes** bring neither.
- **No timer polls.** Timeouts and one timer to the next `until` are allowed, and the Desktop's look at a sign-in, every
  2 s, only while its panel is open.
- **Copy, exact.** The screen's own is in the spec's "The accounts screen".

  | Where | Line |
  |---|---|
  | `<leave>`, below: the button that leaves the limit as it is, on every line with a stop | `Wait`, only while Claude Code's own limit menu is open in the pane: it answers that menu's `Wait here, then continue…`, so the agent goes on by itself at the reset. `Not now` anywhere else, and always for Codex: the line goes, and nothing more; so it does with no stop, and for `unsure`. On a dial, where no line stands beside it: `Wait till 3:45 PM` in place of `Wait` |
  | The choice | `<A> hit its limit (resets 3:45 pm)` · `Switch to <B>` · `<leave>` |
  | The choice with neither `to` nor `why`, no other account anywhere, or nobody can tell who is signed in: the engine's name, as nobody with one account knows `System default` | `Claude Code hit its limit (resets 3:45 pm)` · `<leave>`; `Codex hit its limit (resets 3:45 pm)` · `Not now` |
  | The choice with `signed_out`: the account was signed in here and is signed out, or is on another computer only. Never a folder that nobody has signed in to, as a cancelled `Add account` leaves, nor one on another computer only whose shown name another account here has | `<A> hit its limit (resets 3:45 pm) · Sign in to <B> on <computer>` · `Sign in` · `<leave>`. `<computer>`: the agent's |
  | `none`: the engine's word, as the other one may have room | `Every Claude account hit its limit · <A> resets 3:45 pm` · `Use Codex` · `<leave>`; a Codex agent `Every Codex account …`; where nobody can name it, `first reset 3:45 pm` |
  | `waiting`; `moving` | `Switches to <B> when this turn ends` · `Cancel`; `Switching to <B>…` |
  | `moved` | `Switched from <A> to <B> · same conversation` |
  | `no_room` | `<B> hit its limit (resets 3:45 pm) · Still on <A>` |
  | `draft` | `Send or clear your text first` |
  | `commands`, at a limit; not at one | `<A> hit its limit (resets 3:45 pm) · 2 background commands will stop`; `2 background commands will stop` |
  | `other_copy` | `<B> already has another copy of this conversation`, with `<leave>` alone: a switch would be refused again |
  | `two_panes` | `This conversation is open somewhere else. Close it first.` |
  | `signed_out`; `busy` | `Sign in to <B> on <computer>`; `The agent is still working. Try again.` |
  | `disk`; `went_back` | `Not enough disk space to switch`; `<B> did not start. Still on <A>.` |
  | `lab_refused` | `<Claude Code or Codex> can't continue this conversation on <B>`, with `Go back to <A>`: the agent is on B |
  | `moved` with `unsure` | `Switched to <B>. Check that it went on.` |
  | `refused` with `unsure`: Harness ended in the middle, or the engine came back in another conversation | `Couldn't switch to <B>. Check the agent.` |
  | `stopped` | None: today's row of a stopped agent, which can be resumed |
  | To the agent; a shared pane; outside a pane | `Continue where you left off. Use the same models as before, subagents too.`; `Switched accounts`; `<B> has room` |
  | The screen, beyond the spec | `Folder not found` (a folder that is gone); `3 left to move`; `Same account as <A>` |
  | `Remove…`: `IN_USE`; `SIGN_OUT_FAILED` | `<A> is in use by <agent> and 2 more.`; `<A> is still signed in, so it stays. Try again.` |
  | `Use a folder…`: `NOT_FOUND`; `INVALID_PATH`; `NOT_ANSWERING` | `That isn't a folder.`; `Harness can't use that folder.`; `Couldn't reach that folder. Try again.` |
  | `TOO_MANY` | `Claude Code has 32 accounts already.` |
  | A new agent is held: the folder is gone; no answer | `<A>'s folder is gone. Choose another account.`; `Couldn't read the accounts on Mac Studio. Try again.` |
  | The phone's Accounts page | `Add, sign in or remove on a computer.` |
  | The sign-in panel, beyond the spec's sketch | `Opening the sign-in page…`; `Finishing…`; `Could not open the browser. Copy the link.`; for `Sign in again`, the title `Sign in to <A> · Mac Studio` |
  | It failed, with `Try again` · `Close` | What the engine's refusal says today (`detail`); `Claude Code isn't installed on Mac Studio.`; `Harness can't start Claude Code on Mac Studio.`; `Couldn't reach <A>'s folder. Try again.`; `Couldn't read your shell's setup. Try again.`, with `on Mac Studio` for another computer; `The sign-in ended on Mac Studio.`; `Too many sign-ins. Wait a minute.`; `Mac Studio isn't reachable.`; `Update Harness on Mac Studio.` |
  | The browser, once caught | `Signed in.` `Return to Tim to finish.`, the phone's; refused on the page: `Not signed in.` `Return to Tim.` |

- **Never name another app** as a source of this design, in code, tests, docs or GitHub text.

## Steps of every task

A task gives its failing test (step 1) and its code (step 3). The rest is the same for all; a task marked *one commit*
has no red test.

- [ ] 1. Write the test named under **Red**, with its assertions.
- [ ] 2. Run it alone with the command above. It fails for the reason given, not on an import it should have.
- [ ] 3. Commit the test. Write the **Code** with the signatures under **Produces**.
- [ ] 4. Run the test, then `npm run typecheck` (or `flutter analyze`). Both pass.
- [ ] 5. Commit the code. Every commit carries the brief's `Harness-Agent` trailer.

**A proof task** (2.19, 2.20, 2.21, 2.28, 3.6, 4.12, 5.6, 6.7, 6.8) adds no behavior, so its test can't be red on the
finished branch. It is one commit. Each of its tests is first seen failing with what it proves turned off (the
end-to-end ones with `HARNESSD_TEST_FAULTS=accounts`, which keeps the service from starting), and that output goes in
the pull request. A test that then fails on the branch is a bug: red test and fix in the task that owns the code.

## Review Focus

Input the spec does not name and that is most likely to bite. Each is a test in the task named.

1. **The laptop slept past the reset.** The choice is gone at the wake, and a tap on a stale row answers `STALE_STOP`
   and closes nothing (2.23, 2.16).
2. **Skills and agents that are links**, as people who keep dotfiles have them: the link comes, to the same place; a
   link loop or a dead link is skipped, and the rest still comes (2.10).
3. **An account folder moved or deleted by hand** while it is the account in use: shown as missing, skipped, and a new
   agent on the Desktop is held with a line, never started on System default by itself (2.2, 4.7).
4. **The disk fills during the copy:** no half file under the real name, nothing closed, the row says why (2.24, 2.8).
5. **One folder reached by two paths** (`~/.claude` a link, `/tmp` against `/private/tmp`, another letter case on macOS
   or Windows): one account, and never a "switch" from a folder to itself (2.2).
6. **The edge host restarts in the middle of a copy,** for another service's fault: the half file is gone, the row
   offers the choice again, and nothing was closed (2.13, 2.20).
7. **The edge host restarts while the browser is open:** the next look must not start a second login, which would sign a
   Codex account out again with nobody at its page (2.25, 2.28).
8. **A computer rolled back to an older release while the screen was open** is asked to sign an account in: it must
   refuse, not sign System default out (2.25).
9. **Another page in the person's browser calls the waiting port:** it neither ends the sign-in nor is sent on (4.14).

## Needs from part 1

Part 1's design, as rewritten in the spec. Names are provisional: **`src/accounts/coreDoor.ts` (2.12) alone spells
them**, so a rename moves one task. A change of meaning moves the tasks named.

| # | What parts 2 to 5 rest on | Tasks that move |
|---|---|---|
| N1 | `agent_restart` takes, beside `agentId` and `creationId`: the home (a listed folder, or the machine's default) and, required with it, the session id and the transcript's size in bytes as copied; and that background commands may end | 2.12 |
| N2 | It is taken from a tool client (`ownerApp: false`) for both engines; "listed" reads `claude-profiles.json` and `codex-profiles.json`, also for a folder Harness made. Codex's lister becomes a core file, so no task here edits it | 2.2, 2.12, 2.15 |
| N3 | Refusals close nothing: `SESSION_NOT_IDLE` with a reason that tells working, question, draft and background commands apart, and `AGENT_CHANGED` for another session or size | 2.12, 2.13 |
| N4 | The end names the home that runs and the conversation's id; `RESTART_FAILED` says the old one runs, or none, and then the held input went back to its senders. Both tries end within the gate's 90 s, and neither starts a fresh conversation | 2.12, 2.13 |
| N5 | Asked again with the same `creationId`, or by `agent_create_status`, the same end is told and nothing starts twice | 2.12, 2.13, 2.20 |
| N6 | The `connected` frame's `features` names it (`LOCAL_TOOL_FEATURES`, `localWsServer.ts`) | 2.12 |
| N7 | Input is held and delivered once to the engine the row names | 2.13, 2.19 |
| N8 | The row's home and transcript path change together, at publication; a core that stopped in between settles them by itself | 2.6, 2.13, 2.20 |
| N9 | The account-screen variable on every launch of a moved conversation, and the folder's trust carried | 2.19 |
| N10 | The restart writes Harness's connections into the new home before the launch, as a create does (`syncProfileHome`, `core/agents/create.ts`): only a create calls it today, and the connections are another service's to write | 2.10, 2.19 |

Tasks that cannot pass without part 1 merged: **2.19, 2.20, 2.21, 3.6, 5.6, 6.7, 6.8**, and every part's pull request.
2.12 and 2.13 are written against a fake and start before it. Git history and token usage keys are part 1's.

## Lines in core files

| Part | File | Line |
|---|---|---|
| 2 | `src/core/api.ts` | `export const ACCOUNTS_REQUESTS = [...] as const` (2.16) |
| 2 | `src/core/main.ts` | `accounts: ACCOUNTS_REQUESTS` in `requestsOf`; `if (!outOfProcess.has('accounts')) serviceHost.serve('accounts', inline!.startAccounts, frameParts.scope('accounts', coreApi), ACCOUNTS_REQUESTS)` |
| 2 | `src/harnessd/services.ts` | In `SERVICE_HOSTS.edge`: `'accounts'` last in `services`, `accounts: { fields: ['accountState'] }` in `frameParts`, and in the comment above what it holds there. No `hears`, and both limits as they are |
| 2 | `src/config/harnessHome.ts` | `'codex-profiles': 'data'` in `HARNESS_ENTRIES`, beside `claude-profiles` (2.15): every folder under that one counts as a Claude Code account |
| 3 | `src/lib/productUsageContract.ts`, `src/lib/serviceMetrics.ts` | The counter names (the backend's file, byte for byte), and one spread in `SERVICE_METRICS` |
| 5 | `src/lib/agentSettings.ts` | `switchAccounts` in the interface, defaults, names, experiments and questions: the one way an account's experiment reaches this computer |
| 6 | `src/engines/facets/hooks.ts` | Two entries in `HARNESS_AGENT_TOOLS` (6.5): `accounts: 'harness_accounts'`, `switch: 'harness_switch'`, the one list of what an agent runs without asking |

## Files

New, under `src/accounts/`: `types.ts` the shapes · `files.ts` one file, in pieces · `store.ts` the two state files ·
`identity.ts` who a folder is signed in as · `stops.ts` the typed stop · `watch.ts` when to read it · `shared.ts` an
account's name, place and number, the same on every linked machine, pure · `rules.ts` cooldowns and the next account,
pure · `choices.ts` what each agent is offered · `copy.ts`, `claudeFiles.ts`,
`codexFiles.ts` the session's files · `setup.ts`, `claudeSetup.ts`, `codexSetup.ts` the person's setup · `coreDoor.ts`
the core · `switcher.ts` the switch · `exchange.ts` what linked machines tell · `folders.ts` make, link, sign out,
remove · `automatic.ts` (part 5) · `labels.ts` what a tool calls an account, `events.ts` what happened to an agent (part
6). The verbs: `accounts.ts`, `switch.ts`, `agentAccounts.ts` and `accountEvents.ts` in `src/agentClient/`. The service:
`src/services/accounts.ts`, and `src/services/accountsProcess.ts`, its runner in the edge host: each service there has
one, with its own link to the core. Signing in stays where it is, in `src/lib/engineSignIn.ts` and
`src/services/engineProbe.ts`. Desktop: `desktop/lib/accounts/`, `desktop/lib/settings/sections/accounts/`. Phone:
`mobile/lib/accounts/`.

---

## Part 2: the accounts service (CLI)

Nothing offers a switch when this lands: no client asks, and no account is added.

**Two pull requests** ([part 2's spec](2026-12-18-account-switch-service-design.md), which wins where this plan differs):

| Task | 2A: accounts | 2B: the switch |
|---|---|---|
| 2.1 | `AccountEngine`, `Account`, `Identity`, `LimitWindow`, `UsageWindow`, `Cooldown`, `SharedAccount`, and `Heard` below | `Stop`, `SwitchWhy`, `SwitchBy`, `AccountState`, `SwitchRecord`, `SwitchEnd` |
| 2.2 | All but 2B's | `pickedAt` by agent, `cooldowns`, the limits `use` sets aside, `handled`, `handle`, `switches`, `saveSwitch`, `endSwitch` |
| 2.7 | `fromReading` | `cooldownOf`, `counts`, `blocked`, `nextAccount` |
| 2.12 | `link` | The rest |
| 2.14 | All but 2B's, with `Heard` | A limit set aside here stays aside |
| 2.16 | The service and its place in the edge host; `accounts_list`, `_update`, `_add`, `_remove`, `_sync` | `accounts_choices`, `accounts_switch`, the frame's `accountState` |
| 2.17 | The seal of 2A's requests | The seal of the other two |
| 2.18 | Identity, logout, usage, sign-in | Limits, the menu, the account screen, refusals, models |
| 2.20 | The fleet's cooldown, names and order; the heap during a setup; the footprint | A limit set aside on one computer stays aside there; the kills at each step; the heap during a copy |
| 2.21 | The account added, signed in and removed | The rest |
| 2.22 | Its own half | Its own half |
| Whole | 2.3, 2.4, 2.10, 2.11, 2.15, 2.24 to 2.28, 2.30 | 2.5, 2.6, 2.8, 2.9, 2.13, 2.19, 2.23 |

A type, a method or a request lands with the pull request that uses it, so neither leaves code nothing calls.

**Who is signed in where, and the newest reading** (2.1, 2.2, 2.14, 2.16):

```ts
/** What a linked computer last said of the accounts signed in there. `windows`: its last reading of each. */
export interface Heard { machineId: string; at: number; accounts: { engine: AccountEngine; key: string; windows: UsageWindow[] }[] }
```

- `AccountStore` gains `heard(entry: Heard): Promise<void>`, which replaces that computer's whole entry (of an account it
  still names, the newest reading of each window stays until its reset), `elsewhere(): Heard[]`, and `unlinked(machineIds)`, which drops the others. `rules.ts` gains `newest(readings: readonly
  UsageWindow[][]): UsageWindow[]`: for each window, and each model's, the one with the latest `at`.
- `accounts_sync` answers with the answering computer's own `accounts` beside its `News`. A `put` carries none.
- `accounts_list`: `usage` is the newest of this computer's reading and the heard ones; each engine gains `notHere: [{
  key, number, name, computers: [machineId] }]`, the accounts signed in on another computer and on no folder here.
- **Red:** the rows marked 2A in the spec's "Cases added", each in the task that owns it.

**Part 1's names as built:** the feature is `restart-home`; the request takes `home`, `sessionId`, `transcriptBytes`,
`endBackground`; the spec's table has its answers. `readLinkedCodexHomes` and `resolveCodexHome` are in
`lib/codexHomes.ts`, `linkCodexProfile` and `defaultCodexHome` in `lib/codexProfiles.ts`. N10 is done by the core.

### Task 2.1: The shapes (one commit)

- **Files:** `src/accounts/types.ts`.
- **Produces:**

```ts
export type AccountEngine = 'claude' | 'codex'
/** `home` null: System default. `id`: profileId, opaque. `made`: Harness made the folder. `key`: the last one.
 *  `name`, and `number` for `Account <n>` (6.1), are the account's, the same on every linked machine (2.30). System
 *  default has no number, and its `name` is the one its account has where it was added, or null. */
export interface Account {
  id: string; engine: AccountEngine; home: string | null; name: string | null; made: boolean; key: string | null
  number: number | null
}
export type Identity =
  | { state: 'in'; key: string; email: string | null; organization: string | null; plan: string | null }
  | { state: 'out' | 'apiKey' | 'unknown' | 'missing' }
export type LimitWindow = 'five_hour' | 'seven_day' | 'model'
/** `id` is a hash of agent and time, so it can go in a frame. `resetsAt`, `at`: epoch ms. */
export interface Stop {
  id: string; agentId: string; engine: AccountEngine; window: LimitWindow; model: string | null
  resetsAt: number | null; at: number
}
/** One window of an account's last usage report, however old: `windows` in `usage_read`'s answer (2.4). */
export interface UsageWindow {
  window: LimitWindow; model?: string; usedPercent: number; resetsAt: number | null; at: number
}
/** `ended`: when a later reading showed room. Such a one is kept until `until`, so that an older word of the limit from
 *  another machine doesn't bring it back. */
export interface Cooldown {
  engine: AccountEngine; key: string; window: LimitWindow; model?: string; until: number; hitAt: number; ended?: number
}
/** What is the account's own, by its key: the same on every linked machine (2.30). `at`: when that was changed. */
export interface SharedAccount {
  engine: AccountEngine; key: string
  name?: { value: string | null; at: number }    // null: taken off. Left out: never named
  place: { value: number; at: number }           // sorts the order. `at` 0: nobody has dragged it
  number: { value: number; at: number }          // the first it was given, and when
}
export type SwitchWhy = 'draft' | 'commands' | 'other_copy' | 'two_panes' | 'signed_out' | 'busy' | 'disk' | 'went_back'
  | 'lab_refused' | 'unsure' | 'stopped' | 'no_room'
/** Who asked, the first in this order going first: the person, an agent (part 6), the automatic setting (part 5). */
export type SwitchBy = 'tap' | 'agent' | 'auto'
/** On the agent's frame, which a guest or a shared tab may see: ids and codes only. `moved` has `stop` after a limit
 *  alone. */
export interface AccountState {
  show: 'choice' | 'none' | 'waiting' | 'moving' | 'moved' | 'refused'; stop?: string; why?: SwitchWhy
  from?: string; to?: string; resetsAt?: number; commands?: number
}
/** A switch under way, saved before each step. `said`: the message left for the core. `stop` null: not at a limit, a
 *  silent move unless `self`. `named`: `to` was picked by name, so no other account takes its place. `self`: the agent
 *  asked for itself (part 6). */
export interface SwitchRecord {
  agentId: string; engine: AccountEngine; stop: string | null; from: string; to: string; by: SwitchBy
  named: boolean; self: boolean
  mayEnd: number; step: 'waiting' | 'copying' | 'restarting' | 'saying'; said: boolean
  creationId: string; inputId: string; at: number
}
export type SwitchEnd = 'done' | 'went_back' | 'refused' | 'server_refused' | 'no_account'
```

- **Depends on:** none. **Effort:** medium.

### Task 2.30: One name, place and number on every computer (pure, before 2.2)

- **Files:** `src/accounts/shared.ts`, `shared.spec.ts`.
- **Produces:**

```ts
export const NAME_MAX = 64      // characters, trimmed, no control character
export const SHARED_MAX = 64    // accounts an engine
/** Two machines that merge the same two records get the same one, whoever heard whom. */
export function merged(mine: SharedAccount | undefined, heard: SharedAccount): SharedAccount
/** A drag: the places [keys] hold now, dealt out again in their new order. The records it changed; no other moves. */
export function dealt(records: readonly SharedAccount[], keys: readonly string[], now: number): SharedAccount[]
/** The number each account shows, by key. */
export function numbersOf(records: readonly SharedAccount[]): Map<string, number>
/** The time of a change made here: now, or one past the change it takes the place of. */
export function changeAt(now: number, last: number | undefined): number
/** What another machine sent, checked: a record out of its bounds is dropped and the others stay. */
export function sharedFrom(value: unknown, now: number): SharedAccount[]
```

- **Code:**
  - **Each part by itself.** The name and the place: the later `at` wins. The number: the earlier one. At the same `at`,
    the smaller value, and null before any name. So the order in which the machines hear each other changes nothing.
  - **The place** is at first the time the account was added, with `at` 0, where the earlier wins: undragged, accounts
    stand in the order they were first added anywhere. A drag deals out only the places of the accounts it lists, two
    equal ones made distinct. An account the person added only elsewhere keeps its place between them.
  - **The number.** In the order they were given, each account shows its own when no earlier one has it. One that finds
    it taken shows the smallest number that nobody was given. A new one is given one past the highest shown or given.
  - **Clocks that differ.** `changeAt` makes a change made after another was heard win on every machine, whatever the
    two clocks say. Only two changes made apart are compared by their clocks. An `at` over 31 days ahead is dropped, as
    a cooldown is.
- **Red** (`merged is not a function`): five records heard in every order give three machines the same names, order and
  numbers · named on one, then on the other: the second; both while apart: the later; in the same millisecond: the same
  one on both; a name taken off beats an older name and loses to a newer · one account dragged here and another renamed
  there while apart: both stay · the order is W, X, Y, and a machine that has only X and Y puts Y first: W, Y, X on the
  one that has W · two added apart, undragged: the earlier first on both · a clock an hour ahead renames, then the other
  machine does: the second wins on both · 1 and 2 given on one machine, and 1 later on another that had not met it: the
  last shows 3 on both, and one more added is 4 · a name of 65 characters, one with a control character, an `at` that
  isn't a whole number or is 32 days ahead, another engine, a key that isn't one: that record is dropped, its neighbors
  stay · 65 records of an engine: 64 are read.
- **Depends on:** 2.1. **Effort:** high (data).

### Task 2.2: The state files

- **Files:** `src/accounts/store.ts`, `store.spec.ts`; `src/lib/stateWrites.guard.spec.ts` (owner entry).
- **Consumes:** `atomicWriteJsonAsync`, `readState` (`lib/secureState.ts`); `profileId`, `readLinkedPaths`
  (`lib/claudeHomes.ts`); `readLinkedCodexHomes`, `defaultCodexHome` (`lib/codexProfiles.ts`).
- **Produces:**

```ts
export function createAccountStore(dataDir: string, deps: StoreDeps): AccountStore
// Read once at the start, then answered from memory. Each change is written in turn; its promise ends once on the disk.
// accounts.json: this machine's folders with their last key, in use, removed, the person's pick times; and by key, the
// names, places and numbers (2.30), of accounts that only other machines have too.
// accounts-state.json: cooldowns, switches, handled stops.
interface AccountStore {
  /** Looks at the folders: which are there, which are one. At the start, for a list, before a choice and a switch. */
  look(): Promise<void>
  /** System default first, then linked folders in order, without the removed. */
  list(engine: AccountEngine): Account[]
  /** The one picked, also once its folder is gone (`there: false`), or System default. */
  picked(engine: AccountEngine): { account: Account; there: boolean }
  use(engine: AccountEngine, id: string, at: number): Promise<boolean>   // also sets that key's cooldowns aside here
  /** These two and `setKey` answer the records they changed, to be sent (2.14). Null: no such account, or System
   *  default, which takes no name and no place. */
  order(engine: AccountEngine, ids: string[]): Promise<SharedAccount[] | null>
  rename(id: string, name: string | null): Promise<SharedAccount[] | null>
  shared(): SharedAccount[]
  /** What another machine sent: the ones that changed anything here. */
  hear(entries: readonly SharedAccount[], now: number): Promise<SharedAccount[]>
  setKey(id: string, key: string | null): Promise<SharedAccount[]>   // the record a key known for the first time makes
  add(engine: AccountEngine, home: string): Promise<Account>         // linked already (2.15); no longer removed
  /** A mark here: the profile files are the models service's to write. */
  remove(id: string): Promise<void>
  /** The later of the machine's pick and that agent's hand switch. */
  pickedAt(agentId: string): number
  cooldowns(now: number): Cooldown[]                           // what is chosen by: none ended, none set aside here
  limits(now: number): Cooldown[]                              // what is shown: none ended
  cool(entries: Cooldown[], now: number): Promise<Cooldown[]>  // the ones that changed anything
  handled(stopId: string): boolean
  handle(stop: Stop): Promise<void>
  switches(now: number): SwitchRecord[]
  saveSwitch(record: SwitchRecord): Promise<void>
  endSwitch(agentId: string): Promise<void>
}
/** The kept keys alone, by account id, for another service (2.4). */
export function readAccountKeys(dataDir: string): Readonly<Record<string, string>>
```

- **Code:** an account that was never signed in has no key, so its name, place and number are here alone, by its folder.
  `setKey` gives them to its key, unless another machine has told of that key: then the account's own show. A folder
  signed in with another account shows that account's, and one nobody knew stands where the row stood. Two folders with
  one key are one account: one name, one place, one number. A record stays when its account is removed here, for the
  other machines and for its return; past 64, those on no folder here go first, the longest unchanged of them.
- **Red** (`createAccountStore is not a function`): `order(['b','a'])` with `c` linked lists `default, b, a, c`, and an
  unknown id changes nothing · a removed folder no longer lists, though it is still linked; linked again and signed in
  as the same account, it has its name, place and number again · two paths to one real folder are one account, also by
  another letter case where the file system ignores it · one picked whose folder is deleted stays picked, not `there`,
  and still lists · 65 cooldowns keep the 64 that end last; `until` 32 days ahead is dropped · for one key and window the
  later `until` wins, an `ended` at or after its `hitAt` beats it, whichever comes first, and a later stop beats that ·
  `use(b)` hides `b`'s cooldown here until its `until`, also after the same one is heard again, and `limits` still has
  it · a switch 25 h old is gone · a file that cannot be parsed is set aside by `readState` and lists System default ·
  two changes at once are both in the file, and a write that fails rejects that change alone · folders linked before
  this release list after System default, and `made` is true for those under Harness's own `claude-profiles/`, the ones
  today's `Add Claude account…` made among them · numbers: 1, 2, 3 for an engine as they are added, and in the list's
  order for those linked before; a drag, a rename and a restart change none; 2 removed, the next is 4, and 2 signed in
  again is 2; two added at once get two; System default has none, and `rename` and `order` of it write nothing · a name
  heard for an account that isn't here is kept, and shows once it is added; heard for a key here, it shows at once;
  heard twice, nothing is written · named before it was signed in: the name goes to its key, and a name that key has
  already wins · the account of System default named on another machine: `name` there has it.
- **Depends on:** 2.1, 2.30. **Effort:** xhigh (data).

### Task 2.3: Who a folder is signed in as

- **Files:** `src/accounts/identity.ts`, `identity.spec.ts`; `src/lib/engineAccount.ts` (export the status run and keep
  the parsed object's named fields), `engineAccount.spec.ts`.
- **Consumes:** `accountKey` (`lib/quotaReports.ts`), `readCodexRateLimits` (`accountId`), `CLAUDE_ENV`.
- **Produces:** `createIdentities(deps): { read(account: Account, fresh?: boolean): Promise<Identity> }`. 60 s, one run
  a folder at a time. `CLAUDE_ENV` gains `ANTHROPIC_BASE_URL` and the flags for Foundry, Anthropic on AWS and a gateway,
  and is the one list for the environment, the folder's `settings.json` and the setup (2.10).
- **Code:** for Claude Code, the folder's own `settings.json` is read first, at each `fresh` too: a name of `CLAUDE_ENV`
  set in its `env`, or an `apiKeyHelper`, is `apiKey`, whatever the status run says. Only yes or no leaves that reader.
  System default's folder is read the same.
- **Red**, with a stand-in status run: email `a@example.invalid` and one organization give `key === accountKey('claude',
  'a@example.invalid:org-1')` (lower-cased email) · `orgId` and `storedLoginOrganizationUuid` that differ are `unknown`
  · `authMethod` `api_key` and `oauth_token`, and an environment token, are `apiKey` · signed in with a subscription,
  and `settings.json` there has, one test each, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, and
  each service's flag in `env`, and `apiKeyHelper`: `apiKey`, for an added account and for System default; an empty
  value and other names in `env` are not · one added while the 60 s run is seen by `fresh` · a `settings.json` that
  isn't JSON, or is over 8 MB, is `unknown`; none is as today · Codex with another `model_provider` at the top of
  `config.toml` is `apiKey`; `openai`, and one named only inside a profile table, are not · exit 1 is `out` · no folder
  is `missing` · Codex's key equals `usage_read`'s · two reads in 60 s start one process; `fresh` starts another · what
  is logged holds neither the email, the organization nor a value of `settings.json`.
- **Depends on:** 2.1. **Effort:** high.

### Task 2.4: `usage_read` names Claude Code's account and every window it knows

- **Files:** `src/services/usage.ts`, `usage.spec.ts`.
- **Produces:** `UsageReading` gains `windows?: UsageWindow[]`: each window of the last report, with no age rule.
  Today's `outcome` and `body` stay as they are for older apps. Claude's `account` is the key kept for that folder
  (`readAccountKeys`), so a reading starts no process.
- **Red:** a Claude report of two hours ago with its week at 100% answers `unreachable`, as today, and `windows: [{
  window: 'seven_day', usedPercent: 100, … }]` · a Claude report with both limits gives `five_hour` and `seven_day`,
  each with its own `resetsAt` (Claude Code's status line gives no model's week, so that one is known from a stop alone,
  2B) · with no `accounts.json`, `account` is null · with it, the folder's key · a Claude report from before another
  account signed in there is nobody's (the store keeps `keySince`) · a kept Codex answer of the account before is passed
  by · a Codex window's `at` is when Codex answered, not when it was asked again · Codex's windows map 300 minutes to `five_hour` and 10080 to `seven_day`.
- **Depends on:** 2.2. **Effort:** high.

### Task 2.5: The typed stop

- **Files:** `src/accounts/stops.ts`, `stops.spec.ts`; `src/accounts/__fixtures__/stops/*.jsonl` (made-up ids and text).
- **Consumes:** `quotaStop` (`cable/quotaStop.ts`) for a stop without the fields.
- **Produces:**

```ts
/** The last turn's stop in [lines], oldest first. `stop` null: one no switch answers (credits, spend, team). `model`:
 *  what that turn ran. */
export interface FoundStop { quota: QuotaStop; at: number; stop: Stop | null; model: string | null }
/** `rowModel`: what a limit's name is compared with when the lines don't say the turn's model. */
export function stopIn(engine: AccountEngine, agentId: string, lines: readonly string[], rowModel: string | null):
  FoundStop | null
/** Whether the person has written since [at]: their message carries the work on. */
export function askedSince(engine: AccountEngine, lines: readonly string[], at: number): boolean
export function modelIs(limit: string, model: string): boolean  // 'Opus 5.5' and 'claude-opus-5-5'
```

- **Code:** Claude's line, as 2.1.351 writes it: `rate_limit_info: { status: 'rejected', resetsAt: <epoch seconds>,
  rateLimitType: 'five_hour', overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled', isUsingOverage:
  false }`. `resetsAt` becomes ms here, and nowhere else. `five_hour` and `seven_day` are the account's windows.
- **As captured from 2.1.351** (a container with loopback alone, a made-up account): `rate_limit_info` is under
  `apiErrorParams`, beside `apiError: "usage_limit_reached"`. The types are `five_hour`, `seven_day`, `seven_day_opus` and
  `seven_day_sonnet`; `seven_day_overage_included` names no model, so its words do. The stop's own model is
  `<synthetic>`: the turn's is on the `api-request` line before it. Words such as `resets 3:45pm` are read as of the
  stop's own time, so `stopIn` takes no `now`.
- **A type the code doesn't know** is never the whole account's: the stop's own words are read by `quotaStop`, and count
  when they name a model or a window. When they name neither, `stop` is null and `quota.kind` is `usage`, so it rings as
  today. `stopIn` is pure, so 2.6 logs `limit type not known`, without the type.
- **A 5-hour limit whose words name a monthly spend limit** (extra usage at its cap) is a 5-hour stop, by its type:
  another account can go on.
- **Red:** Claude's line above is a `five_hour` stop with its reset in ms · the same line with `seven_day` is a
  `seven_day` stop with its own reset, days away · the model's from the capture · an unknown type with `You've hit your
  Opus limit` is Opus's, with `You've hit your limit` null · the `system`/`turn_duration` line and the lines without a
  `uuid` after it leave the stop standing · Codex's `usage_limit_exceeded`, its window and reset from the `token_count`
  before it, the spent one of the two · the same without the typed fields, by words; a `usage limit` there with no
  window is the five-hour one when its reset is within 5 hours or not named, else the weekly · credits, spend and team
  stops have `quota` and `stop: null` · the sentence inside an answer, a tool result, or an earlier turn is null · a
  user line after the stop makes `stopIn` null and `askedSince` true · a stop with no reset keeps `resetsAt: null` · the
  id is the same on a second read and holds no agent id.
- **As built:** `model` is null when the turn began before the lines that were read: the caller then takes the row's.
  A stop doesn't say which account was signed in: its time is compared with the sign-in's before an account is cooled.
  Codex's time is the turn's `completed_at`, as a fork writes its history again with the time of the copy. A limit that
  names a model is never the account's window: Codex's `limit_name` gives the model, and only beside a spent window and
  when it is the model the turn ran, or the row's when the lines don't say the turn's; any other name makes `stop` null.
  `modelIs` goes by the family, and by the version when the limit names one; `opusplan` is no Opus agent. A Codex stop's id goes by its whole
  second (`whichStop`), as a copy keeps no more of it.
- **Depends on:** 2.1. **Effort:** high.

### Task 2.6: When a transcript is read

- **Files:** `src/accounts/watch.ts`, `watch.spec.ts`; `src/engines/kit/transcriptOpen.guard.spec.ts` (allowed file).
- **Consumes:** `AgentView` rows from `followLink({ each: true, frames: true })`; `openTranscript`
  (`engines/kit/transcriptOpen.ts`), `pathToWatch` (`lib/pathToWatch.ts`); `stopIn`.
- **Produces:** `createStopWatch(deps: { onStop(found: FoundStop, row: AgentView): void; log(line: string): void }): {
  row(row: AgentView): void; ended(agentId: string): void; close(): void }`
- **Code:** one `fs.watch` a transcript, 300 ms quiet, then the bytes since the last read, 256 KB at most, one file at a
  time. The row's next look compares the size, so a lost event costs one look. Never `agents_watch`: it takes 8 agents a
  connection and 64 a computer, shared with `harness wait`, and makes the core read each pane every 1.5 s.
- **Red:** a stop appended calls `onStop` once, with two events · an old stop already in the file at the start is told
  only if its reset is ahead; old is from before the path was first followed, so a new agent refused on its first prompt
  is told · a row whose `transcriptPath` changed is watched at the new path and no more at the old ·
  a grid, API-connection or OpenRouter row (`row.grid`, `row.gateway`), another engine and a cloud agent are never opened;
  a guest's row is told with `stop: null` · a compacted, replaced or shrunk file is read from its end · 200 rows that do not change read
  no file · a watch that errors (its folder deleted, no more watches to be had) is closed with one log line, and the
  row's looks go on · a disk that doesn't answer is given up, and the next agent has its turn · `close` leaves no watch
  and no timer.
- **As built:** a look that failed, or a watch that ended, is tried again by itself, six times in 27 minutes, and rows
  put no try off; then a row or a change brings the next look, and each row's look starts an ended watch once. The six
  come back once the watch has stood for a minute and a look was fine, also when another file takes its place. A file is read whenever its watch is started.
  `onStop` may answer a promise: it isn't waited for, a failure is logged by kind, and the
  stop is not told again. Old is from before the path was first followed, or over a minute before for a
  conversation bound within that minute (`boundAt`, else `registeredAt`): also after `/new` in an agent opened long ago. So a credits refusal rings
  once more when its conversation is opened again within a minute; it switches nothing. A fork isn't told a stop from
  before its `registeredAt`. One first seen after its reset is told, and the caller asks `counts`. `limit type not known`
  is logged for Codex too.
- **The caller (2.23)** looks whether a stop was `handled`, by its id, before it cools an account: the copy of a
  conversation brings the old stop along, and a restart of the service tells it again.
- **Depends on:** 2.5. **Effort:** xhigh (concurrency).

### Task 2.7: Cooldowns and the next account (pure)

- **Files:** `src/accounts/rules.ts`, `rules.spec.ts`.
- **Produces:**

```ts
export function cooldownOf(stop: Stop, key: string): Cooldown                       // until: resetsAt, else at + 5 h
export function counts(stop: Stop, at: { pickedAt: number; handled: boolean; now: number }): boolean
export function blocked(key: string, model: string | null, cooldowns: readonly Cooldown[], now: number): Cooldown | null
export function fromReading(windows: readonly UsageWindow[], key: string, now: number):
  { cool: Cooldown[]; room: LimitWindow[] }
/** `windows` null: no reading. */
export type Candidate = { account: Account; identity: Identity; windows: readonly UsageWindow[] | null }
export function nextAccount(from: { key: string | null; model: string | null },
  candidates: readonly Candidate[], cooldowns: readonly Cooldown[], now: number):
  { to: Account } | { to: null; firstReset: { account: Account; until: number } | null }
```

- **Red**, one named test a row: a stop before the person's pick, one handled, one whose reset is past: no · no reset: 5
  hours · **a 5-hour stop cools the account until the 5-hour reset, and a weekly stop until the weekly one**, one test
  each · both spent, by two stops or by one reading: two cooldowns, the account is blocked past the 5-hour reset and
  free at the weekly one, and its `firstReset` is the weekly one · signed out, unknown, API key, missing, cooling, and
  the same key in another folder are skipped · a reading with room (59 minutes old, or its window's reset past) goes
  before none and one 61 minutes old, each group in the person's order · a spent reading of yesterday with its reset
  ahead is skipped · Opus's week blocks an agent on Opus and not one on Sonnet · every account blocked: `firstReset` is
  the soonest · System default is a destination.
- **Depends on:** 2.1. **Effort:** high.

### Task 2.24: One file, in pieces (before 2.8)

- **Files:** `src/accounts/files.ts`, `files.spec.ts`; `src/accounts/files.guard.spec.ts`;
  `src/engines/kit/transcriptOpen.guard.spec.ts` (its reader).
- **Consumes:** `openTranscript`, which opens a regular file alone.
- **Produces:**

```ts
/** Writes `<to>.harness-part` beside its place, synced and sized, then renames it. A failure leaves neither name. */
export function copyFile(from: string, to: string, options?: { mode?: number; io?: FileIo }):
  Promise<{ bytes: number; sha256: string }>
/** How many bytes the two have in common from the start. */
export function sameFor(a: string, b: string): Promise<number>
/** Each line of [path] from the one that holds byte [from]; null for one over 1 MiB. */
export function linesFrom(path: string, from: number): AsyncIterable<string | null>
export function removePart(to: string): Promise<void>
```

- **Code:** one 1 MiB buffer for the module. One large file at a time goes through it, whoever asks: the switch, a
  sign-in and the setup wait for each other. Up to four small ones, of 256 KiB at most, go at once, each through its own
  quarter. `from` is opened for reading only.
- **Red:** a 100 MB file made in the test arrives whole, no read asks for more than 1 MiB, all into one buffer, and
  other work queued runs between two reads · two copies asked at once run one after the other · `ENOSPC` at the second
  write, and at the sync, leave neither `<to>` nor its part, and reject with that code · an executable file keeps its
  mode · a part left by a process that died is written over · a source that shrinks while it is read is the bytes that
  were there · `sameFor` and `linesFrom` across a piece's edge, and a line over 1 MiB · the guard: no file in
  `src/accounts/` names a synchronous file call, or `readFile` but in the one bounded reader of JSON and TOML (8 MB),
  here too.
- **Depends on:** none. **Effort:** xhigh (data).

### Task 2.8: The copy, and Claude Code's files

- **Files:** `src/accounts/copy.ts`, `claudeFiles.ts`, and a spec for each; `files.ts`, `files.compare.spec.ts`.
- **Consumes:** `files.ts`. Its `sameFor` and `linesFrom` (2.24) did not land with 2A, which calls neither: they land
  here, with their cases. `from` and `to` have no link on their way (`leadsTo`).
- **Produces:**

```ts
/** `upTo`: one already there stays when its first [upTo] bytes are ours (a fork's parent, 2.9). `kept`: one there that
 *  went on by itself stays, and stops nothing. `after`: it comes once the transcript is in place. */
export interface SessionFile { from: string; to: string; upTo?: number; kept?: true; after?: true }
/** `done`: files only the other account has, of what is done here. They are removed last. */
export interface SessionFiles { transcript: SessionFile; others: SessionFile[]; done?: string[]
  isTalk(line: string): boolean }
export function claudeFiles(home: string, into: string, transcriptPath: string, sessionId: string):
  Promise<SessionFiles>
/** `bytes`: the transcript's size as copied, which the restart names (N1). */
export function copySession(files: SessionFiles): Promise<
  { ok: true; bytes: number; total: number; ms: number } | { ok: false; why: 'other_copy' | 'disk' | 'failed' }>
/** What a process that died left half written. */
export function dropParts(files: SessionFiles): Promise<void>
```

- **Code:** the path under the old home is kept under the new one. Everything already there is checked before anything
  is written. For a transcript: `sameFor`, then every line left in the old copy must be one `isTalk` refuses; a line
  over 1 MiB counts as talk. Claude: a talk line has a `uuid`. After the last answer it writes one
  `system`/`turn_duration` line with one, at the turn's end and so before any copy, then only lines without:
  `last-prompt`, `mode`, `permission-mode`, `session-owner`, `atis-latch`, `api-request-route`, `cost-state`.
  `claudeFiles` rejects for a wrong id or place, a disk that doesn't answer, a folder that is gone, and a `tasks` that is a
  link which leads nowhere: for the switch that is `failed`. A link in the conversation's own folders is left out and counted, as it could lead to a login or have
  both accounts write one file; one above them is followed.
  Claude Code removes a finished task's file and keeps the highest number it removed (`tasks/<id>/.highwatermark`,
  2.1.353). So an `<n>.json` that only the other account has goes there too, up to that number. Without our folder or
  that number none goes: the folder can be gone, or the empty mount point of a disk that isn't there. Nor does one where both share the transcript.
  Just before the transcript is put in place, the one there is looked at again: changed meanwhile is `other_copy`, and
  the next try judges it anew.
- **The switch (2.13)** takes the transcript's size before it calls `claudeFiles`, and copies again when `bytes` differs:
  a whole turn can have come in between. It runs one copy at a time, and asks `claudeFiles` or `codexFiles` again before
  each. `other_copy` can come at the end of a copy too, with other files written.
- **Red:** transcript, `<id>/subagents`, `<id>/tool-results`, `tasks/<id>`, `file-history/<id>` arrive byte for byte,
  and no other session's file does · a destination that is the beginning, with those seven kinds of line after it, is
  replaced · one with a turn of its own is `other_copy`, and every file there is as it was · a side file already there
  is replaced with the transcript's · a write that fails with `ENOSPC` answers `disk` · a missing side folder is fine ·
  a folder with spaces and Vietnamese letters · a size and time log line with no path.
- **Depends on:** 2.1, 2.24. **Effort:** xhigh (data).

### Task 2.9: Codex's files

- **Files:** `src/accounts/codexFiles.ts`, `codexFiles.spec.ts`.
- **Consumes:** `SessionFiles`; the rollouts' folders, suffixes and walk bound as `engines/codex/sessionStore.ts`
  declares them. Not `resolveCodexRollout`: it walks the folders synchronously. The subagents' ids from the calls in the
  rollout, as `engines/codex/normalizer.ts` reads them.
- **Produces:** `codexFiles(home: string, into: string, transcriptPath: string, sessionId: string):
  Promise<SessionFiles>`. A talk line is a `response_item` or `compacted`: after the last `response_item` Codex adds
  only `event_msg` and `token_usage_record` lines.
- **Code:** a rollout's first line (`session_meta`) says in which rollout it begins, `history_base.thread_id`, a rollout's
  own id, and how far into it, `end_byte_offset`, which is the parent's `upTo`. Not `forked_from_id`: a fork of a fork
  can begin in the first of the three, and a conversation whose earlier prompt was edited goes on in a new rollout
  (`rollout-…-<thread>_<rollout>.jsonl`) with no `forked_from_id`. A subagent's copy already there is `kept`, whatever it
  holds, and stops no switch. Like `claudeFiles` it rejects: `OTHER_COPY` is `other_copy` for the switch, anything else
  `failed`.
- **The switch (2.13)** names the conversation's file as it is now, as an edited prompt changes it, and calls this again
  before each new copy. After the restart it compares the file's path too, not the id alone. Back on an account where the
  conversation was before an edit, it is refused as `other_copy`: Codex there would go on in the old rollout, under the
  same id (seen with 0.178.0).
- **Red:** the rollout lands at the same `sessions/YYYY/MM/DD` path · a forked thread brings its parent's, and that
  one's parent's, 1,000 at most as each edited prompt adds one, in a loop too · a parent already there that went on by itself past `end_byte_offset` stays
  as it is; one that differs before it is `other_copy` · a parent in `archived_sessions`, on either side · the
  conversation's own earlier rollouts come after it, so that a copy that stopped can be made again · one Codex compressed
  (`.jsonl.zst`) is carried as it is, and with another copy there already is `other_copy` · a parent that is missing is
  `failed`, before anything is copied · the rollouts of its subagents, and theirs, come too, 256 at most, the newest
  first; one that is missing is left out and counted in the log; one already there and longer stays · the agent's card
  of an earlier subagent has its details on B.
- **Depends on:** 2.8. **Effort:** high.

### Task 2.10: The person's setup in a Claude Code folder Harness made

- **Files:** `src/accounts/setup.ts`, `claudeSetup.ts`, `setup.spec.ts`, `claudeSetup.spec.ts`;
  `src/lib/stateWrites.guard.spec.ts`.
- **Consumes:** `files.ts`; `foreignHookBlocks` (`engines/kit/notifyHooks.ts`), `harnessRules`
  (`engines/kit/hookSettings.ts`).
- **Produces:** `prepareSetup(account: Account, source: string, deps): Promise<{ changed: number; left: number }>`. It
  does nothing unless `account.made`; today's `Add Claude account…` folders are. `accounts-setup/<id>.json` keeps the
  hash of each file, key and MCP server it last wrote, so what that account changed or deleted itself is told apart, and
  each file's size and time, so one that did not change is not read again.
- **Code:** one run an account: a second call waits for the first and is answered by it. The two records that hold paths
  are `plugins/installed_plugins.json` and `plugins/known_marketplaces.json`. Harness's own connections are left to the
  restart (N10): the person's `.claude.json` has them too, told by their command, Harness's `mcp-shim.mjs`, or their
  bridge address.
- **Red:** skill, agent, command, rule, output style, `CLAUDE.md` and `keybindings.json` arrive, executable bit kept · changed in System default: arrives at the
  next call · changed or deleted in the account: left · nothing changed: the next call opens no file but the records · a
  linked skill folder arrives as files; a loop and a dead link are skipped · plugin records name the new folder ·
  settings merge by key, `enabledMcpjsonServers`, `disabledMcpjsonServers` and `enableAllProjectMcpServers` with them,
  so that no project asks again; `apiKeyHelper`, `awsAuthRefresh`, `awsCredentialExport`, `gcpAuthRefresh`,
  `otelHeadersHelper`, `forceLogin*`, `env` names of `CLAUDE_ENV` or with KEY, TOKEN, SECRET or PASSWORD, Harness's
  hooks and its permission rules are not there · `.claude.json` gains the person's MCP servers by name, none of
  Harness's connections, and no other key of that file; one that holds a key comes whole, into a folder Harness made
  alone, and no value of it is in a log line, an error or the answer · a file that was there before the first copy is left · a folder
  the person made is not opened · past 10,000 files or 200 MB it stops, and a settings file over 8 MB is left out: the
  log says so by count.
- **Depends on:** 2.1, 2.24. **Effort:** xhigh (security, data).

### Task 2.11: The same for Codex

- **Files:** `src/accounts/codexSetup.ts`, `codexSetup.spec.ts`.
- **Consumes:** `setup.ts`; `withoutReviewRecords`, `headers`, `tomlKey` (`hookReview.ts`).
- **Produces:** `codexSetup`, the engine part `prepareSetup` calls.
- **Red:** `AGENTS.md`, `AGENTS.override.md`, `rules`, `skills`, `prompts` as 2.10's files · `config.toml` merges by top-level key and table;
  `projects` (folder trust), hook review records, Harness's own tables, `experimental_bearer_token` and header tables
  are left out · comments and tables the account wrote itself stay.
- **Depends on:** 2.10. **Effort:** high.

### Task 2.12: The door to the core

- **Files:** `src/accounts/coreDoor.ts`, `coreDoor.spec.ts`; `src/agentClient/daemon.ts` (`Daemon.features: readonly
  string[]`, from the `connected` frame), `daemon.spec.ts`; `src/cable/limitMenu.ts` (`limitMenuAnswer`),
  `limitMenu.spec.ts`.
- **Produces:**

```ts
export type Look = { state: 'idle' | 'working' | 'asks' | 'draft' | 'unknown'; dialog: string | null; commands: number }
export type Restarted =
  | { ran: 'new' | 'old'; sessionId: string | null } | { ran: 'none' }
  | { refused: 'working' | 'asks' | 'draft' | 'commands' | 'changed' | 'unsupported' | 'other' }
export interface CoreDoor {
  look(row: AgentView): Promise<Look>                                   // agent_close mode inspect
  settled(row: AgentView, signal: AbortSignal): Promise<Look>           // the first look that is not 'working'
  closeLimitMenu(row: AgentView): Promise<boolean>
  restart(ask: { row: AgentView; sessionId: string; home: string | null; bytes: number; commandsMayEnd: number
    creationId: string }): Promise<Restarted>
  say(agentId: string, text: string, inputId: string): Promise<'taken' | 'rejected' | 'unsure'>   // input_ack
  usage(engine: AccountEngine, id: string): Promise<UsageWindow[] | null>   // usage_read's `windows` (2.4)
  /** `claude_profile_link`, `codex_profile_link`. */
  link(engine: AccountEngine, path: string): Promise<{ path: string } | { error: 'INVALID_PATH' | 'NOT_FOUND' }>
}
export function createCoreDoor(open?: typeof openDaemon): CoreDoor
```

- **Code:** a line is `openDaemon(whereFor(undefined))`, as the home bridge opens one from the edge host.
  `closeLimitMenu` reads the rows of the question that is open from what the daemon tells each line as it opens, and
  answers only when all of them are the menu's: `question_response` with its first row, every row it read
  (`limitMenuAnswer`) and no request id, so the core types it only where the pane still shows those very rows. An agent's
  own question in the same words is never answered. A menu the core hasn't read yet is waited for, 10 s at most.
  `settled` watches that one agent with `agents_watch` (8 at most at once) and looks again at each change. `restart` waits
  120 s, then asks `agent_create_status` with the same `creationId`.
- **Red**, over a fake daemon: no feature named: `{ refused: 'unsupported' }` and no `agent_restart` sent · each refusal
  and end of N3 and N4 · a lost answer found by its `creationId` and no second restart · `input_ack` `unknown` and
  `timeout` are `unsure` · every line opened is closed, also on a throw.
- **Depends on:** 2.1; N1 to N6 for the names. **Effort:** high.

### Task 2.13: The switch

- **Files:** `src/accounts/switcher.ts`, `switcher.spec.ts`.
- **Consumes:** `AccountStore`, `CoreDoor`, `copySession`, `claudeFiles`, `codexFiles`, `dropParts`, `prepareSetup`,
  `nextAccount`, `askedSince`.
- **Produces:**

```ts
export function createSwitcher(deps: SwitchDeps): {
  /** Whether [to], picked by name, can take the agent now. Null: yes. Changes nothing. */
  check(row: AgentView, to: Account, mayEnd: number):
    Promise<{ why: SwitchWhy; until?: number; commands?: number } | null>
  ask(want: { row: AgentView; stop: Stop | null; to: Account | null; by: SwitchBy; mayEnd: number; named?: boolean
    self?: boolean }): { state: 'waiting' | 'moving'; ended: Promise<SwitchEnd> } | { error: 'ALREADY' }
  cancel(agentId: string): boolean              // one still waiting
  /** The account a switch from [from] would take now. `ask` uses it whenever `to` was not picked by name, and so does
   *  `harness accounts --next` (6.3). Identity and usage are asked fresh, again while the one picked is spent. It
   *  queues and keeps nothing. */
  next(engine: AccountEngine, from: { key: string | null; model: string | null }):
    Promise<ReturnType<typeof nextAccount>>
  dropAutomatic(): void                         // those not yet at 'restarting'
  turnEnded(row: AgentView, error: boolean): void   // the first turn after a switch
  state(agentId: string): AccountState | null
  resume(rows: readonly AgentView[]): Promise<void>   // a daemon that restarted midway
}
// SwitchDeps adds: now(), log(line), changed(agentId), ended(engine, by, end: SwitchEnd)
```

- **Code:** one queue, in the order of `SwitchBy`. The record is saved before each step, and `said: true` before the
  message leaves. `stop: null` is a silent move: no message.
  - **Picked by name** (`named`: 4.18's pick, and part 6): `to` or nothing. Where a choice goes to the next account, a
    named one ends as `refused`, with its `why`.
  - **A tap on a choice** (`by: 'tap'`, not `named`): `to` is the account its button named, and it goes there or nowhere.
    Where another is next once its agent is at rest, or none is, nothing is copied, the choice is made again
    (`SwitchDeps.offers`), and the row has that choice in place of the switch. Only where that still names `to`, as when
    it just didn't answer, it is `refused` with `busy`. An automatic one takes the next one.
  - **Its agent works, or asks the person:** a named one waits for the turn's end and holds no place in the queue
    meanwhile. `turnEnded` wakes it, with one timer for the first that runs out: no polling. It ends after 30 minutes
    (`busy`), with the agent stopped or deleted, at `cancel`, or at a later ask of a `by` that goes first. One tap
    takes the place of another.
- **Red**, with a fake door and temp folders:
  - order: `closeLimitMenu`, `settled`, identity and usage asked fresh, setup, copy, restart with that copy's `bytes`,
    then `say('Continue where you left off. Use the same models as before, subagents too.')` once, then `moved`;
  - `draft` and `commands` (more than `mayEnd`): nothing copied, nothing restarted, the choice stays with its `why`;
  - automatic, the destination signed out meanwhile: the next one is taken; none left: `no_account`; `next` just before
    answers the account `ask` then takes, in each of these cases, and leaves no record;
  - a tap, with the order changed, `to` spent by its fresh reading, signed out or being taken off: nothing copied, nothing
    restarted, no state of the switch's own; a tap on the new one then goes there;
  - **the destination at its limit by its fresh usage reading** (five-hour, weekly, or the week of the agent's model),
    its last reading having shown room: nothing is copied there, it cools down to that reading's reset, and an automatic
    switch takes the next one; none left: `no_account`, the second line, nothing closed · another model's week does not stop it · no
    answer in 5 s: the last reading decides;
  - `changed` three times: three copies, then `busy`, nothing closed; `changed` once: one switch; the row names another
    session by then (a resume inside the engine): no second copy, the switch and its choice end, nothing closed;
  - `ran: 'old'`: `went_back`; `ran: 'new'` in another conversation: one restart back with the old home, then
    `went_back`; `ran: 'none'`: `stopped`;
  - the person's message held or sent since the stop (the new engine works, `coming` on a last look, or `askedSince`): `say` is not
    called;
  - `unsure`: never sent again;
  - Claude's account dialog (`look().dialog === 'account'`) after the restart or the message: `lab_refused`, message not
    sent twice, its end `server_refused`. The agent stays on B: the core restarts none that stands at a question, so the
    person answers it, or goes back by the row; Codex's first turn ending in an error that is no
    usage stop and no `server_overloaded` (its code for a refused history has not been seen, so a network error counts
    too, which is safe): the same, with no restart by itself;
  - a copy that answers `failed`, and a refusal with no name of its own: `went_back`, nothing closed;
  - one conversation in two rows' `sessionId`: `two_panes`. So is one that another engine has open with no row that says so, as
    where it was resumed by hand in a second pane, or outside Harness (`accounts/holders.ts`: Claude Code's record of its
    process, the rollout Codex holds open), at the tap and again before each copy;
  - two taps: the second is `ALREADY`; a tap while an automatic one waits: the tap runs and the automatic one is gone;
  - named: signed out, or at its limit by the fresh reading: `refused` with `signed_out` or `no_room`, nothing copied,
    and no other account taken · idle and not at a limit: switched, no message, `moved` without `stop`;
  - named, working: `waiting`, and another agent's switch goes ahead of it; at the turn's end it runs; its turn ends on
    the limit: the message is sent and the choice is gone; 30 minutes: `busy`, nothing closed; `cancel`, and a second
    pick: the first never runs; unsent text or background commands at the turn's end: `draft`, `commands`;
  - `resume` at each `step`: before `restarting` dropped, with its half files, but a named one waits again until its 30
    minutes are over; at `restarting`, by the row's home and `creationId`; at `saying` with `said: true`, no message.
- **Depends on:** 2.2, 2.3, 2.5, 2.7, 2.8, 2.9, 2.10, 2.11, 2.12. **Effort:** xhigh (concurrency, data).

### Task 2.14: What linked machines tell each other

- **Files:** `src/accounts/exchange.ts`, `exchange.spec.ts`.
- **Consumes:** `linkedMachines`, `linkedIn`, `ACCOUNT_MACHINES_MAX` (`lib/accountDial.ts`); `openDaemon(where,
  machineId)`; `sharedFrom` (2.30); `AccountStore.cool`, `hear`, `shared`.
- **Produces:** `interface News { cooldowns: Cooldown[]; accounts: SharedAccount[] }`; `createExchange(deps): {
  send(news: Partial<News>): void; ask(olderThanMs?: number): Promise<void>; take(payload: unknown): Promise<News> }`.
  `accounts_sync` carries a `News` to put, or nothing to get; both answer all that machine holds.
- **Code:**
  - Each machine 5 s, four at once. The bound is the one there is, 16 machines. A change is sent as its own records
    alone; an answer is whole, 64 cooldowns and 128 accounts at most, under 70 KB.
  - **Who hears later.** A change that reached no one is not kept to be sent again: the other machine asks. `ask` runs
    as the service starts; before an account is chosen and as an agent's row changes, when the last one is over 10
    minutes old; and for a list (2.16), when it is over a minute old. A service is told neither that the relay
    reconnected nor that its computer woke, so what is done there is what asks. No timer; a computer with no added
    account is told, and asks nothing.
- **Red:** a new cooldown, its end, a name and an order go once to each linked online machine and never back to where
  they came from · named here with the other machine off, with this one's service down, and with the relay away: the
  other has it after its first row change, and its first list · `UNSUPPORTED` (an older machine), no link and no answer
  are one log line by code each, and the others still get it · a machine someone else shares is never asked nor sent to
  · `take` keeps well-formed entries only, 64 cooldowns at most, none over 31 days, and lets one set aside here stay
  aside · an ended cooldown heard from a third machine that missed the end does not come back · 100 row changes in 10
  minutes: one ask · no email, organization, plan, account id or folder is in what is sent: an account is its key, and
  its name what the person typed.
- **Depends on:** 2.2. **Effort:** high.

### Task 2.15: Make, link, sign out, remove

- **Files:** `src/accounts/folders.ts`, `folders.spec.ts`; `src/config/harnessHome.ts` (the [core
  line](#lines-in-core-files)), `harnessHome.spec.ts`.
- **Consumes:** `CoreDoor.link` and `endSignIn`; `AccountStore.add` and `remove`; `prepareSetup`; `createIdentities`;
  `engineRunner` (`lib/engineCommand.ts`) for the logout: it starts an engine hidden, gives up waiting at its time and
  never ends one.
- **Produces:**

```ts
export function createFolders(deps): {
  /** A new folder of Harness's, linked, with the person's setup in it. Not signed in: that is 2.25, with its id. */
  make(engine: AccountEngine, creationId: string): Promise<{ account: Account } | { error: 'TOO_MANY' | 'FAILED' }>
  link(engine: AccountEngine, path: string):
    Promise<{ account: Account } | { error: 'INVALID_PATH' | 'NOT_FOUND' | 'TOO_MANY' }>
  /** `agents`: the ids of those that use it. */
  remove(id: string, rows: readonly AgentView[]):
    Promise<{ ok: true } | { error: 'IN_USE'; agents: string[] } | { error: 'NOT_FOUND' | 'SIGN_OUT_FAILED' }>
}
```

- **Code:** the logout is the engine's own, `claude auth logout` or `codex logout`, under that folder, 20 s, with no name
  of `CLAUDE_ENV` in its environment. The whole sign-out has 25 s, as the core waits 30 s for a service's answer. What it says is not taken: the identity is asked afresh, and `out` removes the
  account. With a key, in the shell or in the folder's settings, it never says `out`: then `apiKey` removes it too, if the
  logout ended with 0. `in` and `unknown` keep it, whatever the logout said. A folder that is gone needs no logout. Every
  sign-in into the folder is ended first, and its process is gone, before the logout starts.
- **Red:** `make` takes the next free folder under `claude-profiles/` (Codex: `codex-profiles/`), links it and prepares
  the setup; no engine is started · the same `creationId` twice, also both at once: one folder, one account · a link
  that fails leaves no folder: `FAILED` · the 33rd account is `TOO_MANY` · a `\\wsl$\` or `\\wsl.localhost\` path is
  `INVALID_PATH`, a file is `NOT_FOUND` · remove with a running or stopped-and-resumable agent on it is `IN_USE` with
  its id · Harness-made: logout under that folder and no other, then marked removed, every file still there and the
  folder offered again under `Add account`; the person's: marked removed, no logout · a logout that hangs, or exits 0
  with the folder still signed in: `SIGN_OUT_FAILED` once its time is over, and the account stays; one that exits 1 with
  the folder signed out: removed · a key in the shell, and one in the folder's `settings.json`: removed after a logout that
  exits 0, `SIGN_OUT_FAILED` after one that exits 1 · a login finished after the remove was asked: nobody is signed in
  there · the account in use removed: System default · no output of the engine's in the log.
- **Depends on:** 2.2, 2.3, 2.10, 2.11, 2.12. **Effort:** high.

### Task 2.26: Cancel a sign-in (before 2.25)

- **Files:** `src/lib/engineSignIn.ts`, `engineSignIn.spec.ts`.
- **Produces:** `engine_sign_in { operationId, cancel: true }` answers `{ ok: true, state: 'cancelled' }`, or how the
  sign-in stands when it is too late.
- **Code:** what may be ended is ended at once, as a new sign-in ends it today. A Claude Code under 60 s old may be
  renewing a login, so it gets no signal: it is marked, and the timer it has ends it at its 60 s. One whose sign-in is
  being taken (`checking`) is left to finish, and answers `checking`. Codex renews nothing, so it is always ended.
  Marked or ended, its id answers `cancelled` and takes no redirect and no code.
- **Red**, on the fake clock of "a sign-in replaced by another": Claude Code at 2 minutes and Codex at 1 s are ended at
  once · Claude Code at 10 s: no signal, `cancelled`, ended at 60 s awake and its `BROWSER` folder gone · being taken:
  no signal, `checking`, then `done` · a redirect or a code after it: nothing replayed, nothing written · one cancelled
  young whose browser finished it all the same says `done` · cancelled young, then a new one: it goes beside, and at its
  60 s makes room for a third · twice, or an id not here: `cancelled`, and nothing starts · no timer is left.
- **Depends on:** none. **Effort:** xhigh (concurrency).

### Task 2.25: A sign-in into an account's folder

- **Files:** `src/lib/engineSignIn.ts`, `engineSignIn.spec.ts`, `engineSignIn.real.spec.ts`,
  `engineSignIn.windows.real.spec.ts`; `src/services/engineProbe.ts`, `engineProbe.spec.ts`; `src/accounts/store.ts`,
  `store.spec.ts`.
- **Consumes:** `profileId`, `readLinkedPaths`, `readLinkedCodexHomes`; `finishFirstRun` and `trustHarnessFolder`, which
  take an environment already.
- **Produces:**

```ts
/** accounts/store.ts, from the files, as readAccountKeys: the added account [id] stands for, its folder as it was
 *  linked. Null: System default, one removed, one whose folder is gone, or no such id. */
export function readAccountFolder(dataDir: string, machineId: string, id: string):
  { engine: AccountEngine; home: string } | null
/** lib/engineSignIn.ts. `device`: 2.27. */
export interface LoginAt { home: string; device?: true }
export function startEngineLogin(engine: SignInEngine, platform?: NodeJS.Platform, at?: LoginAt): EngineLogin
export interface EngineLogin { /* as today */ opens?: true }   // it opens its page in this computer's browser by itself
// EngineSignIns: start and firstRun gain an optional last argument; read(input, account?: { engine, home })
```

| `engine_sign_in` | Takes | Answers |
|---|---|---|
| Without an account | as today | as today |
| To start | `{ operationId, account: id, start: true, device?: true }` | `{ state: 'starting' }` or `{ state: 'page', url, codeUrl, userCode?, opened?: true }` |
| After that | `{ operationId, account: id }`, with `callback`, `code` or `cancel` when there is one | `page`, `checking`, `done`, `cancelled`, or `{ error, detail }` |

- **Code:**
  - **Who turns the id into a folder:** the engine probe's service, by `readAccountFolder`, at each request. It reads
    the two files itself, so it asks the accounts service nothing, in the edge host and in the core's process alike.
  - **An older computer** reads only `engine` and would sign System default out. So a request with an account has no
    `engine`: what is there today answers it `INVALID_REQUEST` and starts nothing, also after a rollback with the
    screen open. One with both is refused here too, so that no client can be written the unsafe way.
  - **Only `start: true` starts a login.** Today any question with an id not here starts one; with an account it answers
    `SIGN_IN_EXPIRED`.
  - **The login** has `CLAUDE_CONFIG_DIR` or `CODEX_HOME` set to the folder as it was linked, the very text a launch
    gives: Claude Code names its saved login by it. The first run is recorded in that folder. So would be the trust of a
    `folder`, but the Desktop sends none: a create and a switch record it themselves.
  - `opened` is Codex's on macOS and Windows, and is said only of a sign-in with an account.
- **Red:** an account's login runs with its folder, `done` writes that folder's `.claude.json`, and System default's is
  as it was, byte for byte · a folder linked by a link keeps the link's text · an id of System default, of a removed
  account, of a folder that is gone, and one nobody has: `ACCOUNT_NOT_FOUND`, nothing starts · an account removed
  meanwhile: the same, and its redirect is not replayed · `{ operationId, account }` read without its folder, as an
  older computer reads it, and one with `engine` beside it: `INVALID_REQUEST`, nothing starts · a look, a redirect, a
  code or `device` for an id not here, without `start`: `SIGN_IN_EXPIRED`, nothing starts · `start` twice with one id:
  one login · a guest: `OWNER_REQUIRED` · Codex on macOS and Windows says `opened`, on Linux and Claude Code not · on
  Windows, from npm's shim, into a folder with a space · the log holds no folder, page or code · every test there is
  today passes with no line of it changed, `start` still called with the engine alone.
- **Depends on:** 2.2, 2.26. **Effort:** xhigh (concurrency, security).

### Task 2.27: Codex by a one-time code

- **Files:** `src/lib/engineSignIn.ts`, `engineSignIn.spec.ts`, `engineSignIn.windows.real.spec.ts`.
- **Produces:**

```ts
/** What `codex login --device-auth` printed, once both have come. [issuer]: set by the weekly guard alone (2.29). */
export function deviceSignInOf(output: string, issuer = 'https://auth.openai.com'):
  { page: string; code: string } | { refused: SignInRefusal } | null
```

- **Code:** the same login, started by `codex login --device-auth`: the same environment, tie, time and end. Its answer
  is `{ state: 'page', url, codeUrl: null, userCode }`. The output is read as `printedPageIn` reads it, its colour codes
  out and each leaving a line break. The page is the address after `Open this link`, and only exactly
  `<issuer>/codex/device` is taken. The code is the line alone after `one-time code`, two groups of 3 to 8 capitals and
  digits with a dash between; anything else there is refused as `form`, and never shown. Codex 0.178.0 printed 4 and 5.
- **Red:** its output as it prints it, in colour and with a made-up code, gives both; cut inside a colour code, the page
  or the code, it waits · refused, the login ended, with `codexPageRefused` and the check in the log: `http`, another
  host, a lookalike, a port, userinfo, a longer path, a query, a fragment, and a code in other letters · exit 0 is
  `done`; exit 1 before the page (no network) is `SIGN_IN_FAILED` · a redirect for it is `NOT_EXPECTED` · started after
  `codex login`, that one is ended first · for Claude Code or without an account: `INVALID_REQUEST` · on Windows,
  hidden, from npm's shim.
- **Depends on:** 2.25. **Effort:** high.

### Task 2.23: The choice (before 2.16)

- **Files:** `src/accounts/choices.ts`, `choices.spec.ts`.
- **Consumes:** `FoundStop`, `AccountStore`, `rules.ts`; the identity and the reading of an account as functions, so it
  needs no core.
- **Produces:**

```ts
export interface Choice { agentId: string; stop: Stop; model: string | null; state: AccountState; codex: boolean }
export function createChoices(deps: ChoiceDeps): {
  stopped(found: FoundStop, row: AgentView): Promise<void>
  asked(agentId: string): void                    // the person wrote to that agent
  wait(agentId: string, stopId: string): boolean  // false: not the stop it shows
  answered(agentId: string, stopId: string): void // a switch took it
  /** Something new was read or heard: every open choice is made again. */
  again(): void
  at(agentId: string): Choice | null
  all(): Choice[]
  close(): void
}
// ChoiceDeps adds: changed(agentId), cooled(entries), allLimited(engine), commands(row): Promise<number>, now()
```

- **Red:** a stop that counts makes one cooldown and one choice with the next account · one that does not makes neither:
  the typed stop alone does, never Claude Code's menu with no failed turn behind it · an agent whose account is `apiKey`
  makes neither, by its folder's `settings.json` as by its environment · two agents on one account: one cooldown, two
  choices · the account is the one in the row's home, not the one in use · a spent reading makes a cooldown, a later one
  with room ends it and the end goes to the exchange as the limit did, and an open choice takes the account that has
  room now · all limited: `show: 'none'` with the first reset, and `codex: true` only with Codex signed in here with
  room · background commands are counted in `commands` · the person's `wait` or `dismiss`, their next message and the
  reset each clear it · a clock that jumped past the reset in a sleep clears it at the first call after · the
  same stop read again after either, or after a restart, makes none; one not answered is made again from the transcript
  (2.6).
- **As built:** readings become limits, and end them, in the exchange alone (2.14); 2.16 calls `again()` once that is
  done, and after a sign-in, an order or a limit heard. `identity` tells the store whose it is before it answers. With no
  other account anywhere the stop is told alone, as a `choice` with neither `to` nor `why`: the Desktop and the phone say
  no Finished of a turn whose limit they were told of (#5766), and an agent that stops at its limit always calls its
  person once. The daemon still calls that turn finished: to an older app it is the only word of it. The same
  while a sign-in can't be told and no other account is left: "every account" could be false. The Desktop tells a turn
  that the same limit refuses again, by its account and its reset, with no second alert until one has ended well and the
  next has begun (4.6): a refused turn ends as a good one does, and its stop is told a moment later.
  With an account that nobody is signed in to, a sign-in is offered: in a folder here, else of an account signed in on another computer alone
  (`elsewhere`, its key). `pickFor`, `onlyAgents` of the store: an agent's own pick, and the agents that are no more.
- **Depends on:** 2.2, 2.5, 2.7. **Effort:** high.

### Task 2.16: The service, in the edge host

- **Files:** `src/services/accounts.ts`, `accountsProcess.ts`, specs beside them; `src/services/inline.ts`,
  `inline.spec.ts`; `src/serviceProcess.ts` (`SERVICE_RUNNERS`), `serviceProcess.spec.ts`;
  `src/services/framePublisher.ts` (a service with no older query to fall back on), `framePublisher.spec.ts`; the [core
  lines](#lines-in-core-files), with `src/harnessd/services.spec.ts` (the two lists of the edge host's services).
- **Consumes:** everything above; `runServiceProcess`, `processCoreApi`, `followLink`, `createFramePublisher`, as
  `workspacesProcess.ts` uses them.
- **Produces:** `startAccounts(core: CoreApi, ports: CorePorts): ServiceRequests`, and `runAccountsService(options):
  ServiceProcess` around it, alone on its link. Every request is `ownAccount(asker)` only: `asker.owner && (asker.local
  || asker.accountOwner === true)`, as `services/projects.ts` has it:

| Request | Takes | Answers |
|---|---|---|
| `accounts_list` | `{ refresh?: id }` | `{ engines: [{ engine, accounts: [{ id, key, number, name, email, organization, plan, state, inUse, limitedUntil, usage, sameAs?: id }], newAgents: id, offered: [{ path, label }], sameAsDefault?: id, left? }] }`; with `labels: true`, 6.1's and 6.10's, and nothing of this one |
| `accounts_list`, for an app about to start an agent | `{ newAgents: true }` | `{ engines: [{ engine, newAgents: id, newAgentsHome: path \| null }] }`, null for System default, from the store alone; a picked folder that is gone: `{ engine, newAgents: id, missing: true, name, number }` |
| `accounts_list`, for an app that marks the account an agent is on | `{ agentId }`, without `labels` | `{ agentId, account: id \| null }`, null for none of those listed and for an engine that has none; `NOT_FOUND`: no such agent; `NOT_KNOWN_YET`: a new agent, with neither a folder nor a conversation on its row; `NOT_ANSWERING`: it can't be told now |
| `accounts_update` | `{ engine, action: 'order' \| 'rename' \| 'use' \| 'dismiss', … }` | the list |
| `accounts_add` | `{ engine, creationId }` for a new folder, `{ engine, path }` for one that is there | `{ account }` or 2.15's errors |
| `accounts_remove` | `{ id }` | `{ ok }` or 2.15's errors |
| `accounts_choices` | none | `{ choices: [{ agentId, state: AccountState, from: name, to: name, codex: boolean }] }` |
| `accounts_switch`, a choice | `{ agentId, stop, action: 'switch', to: id, mayEnd? }`, `to` the account its button named; `{ agentId, stop, action: 'wait' \| 'dismiss' \| 'back', menu? }` | `{ ok }` at once, or `STALE_STOP`, `STALE_OFFER`, `UNSUPPORTED` |
| `accounts_switch`, picked by name | `{ agentId, to: id, mayEnd? }` (4.18); `{ agentId, action: 'cancel' }`; by label, 6.2 | `{ state: 'waiting' \| 'moving' }` at once, or `{ error: 'REFUSED', why, resetsAt?, commands? }`, `ALREADY_ON`, `NO_ACCOUNTS`, `NOT_YOURS`, `ALREADY`, `UNSUPPORTED` |
| `accounts_sync` | 2.14 | 2.14 |

- **No request is `LOCAL_ONLY`.** The person's other computers may add, sign in and remove here (spec, call 7), and
  refusing them would protect nothing: they already open a shell here (`shell_open`) and link any folder
  (`claude_profile_link`, `codex_profile_link`). `ownAccount` is the rule for all seven, and the relay's seal (2.17).
  `asker.owner` alone is not enough: it is also true for a verified machine share (`core/api.ts`, `Asker`).
- **Code:** `refresh` asks that account's identity and usage afresh, which is how a sign-in shows. `sameAs` is the first
  account in the order with the same key, when that is another. `key` is the one `usage_read` answers as `account`, so
  an app knows one account on two computers. `limitedUntil`, and `limited` in 6.1, are from `limits`: a limit shows on
  every computer, also where the person picked that account anyway. A list first asks the other machines when they were
  asked over a minute ago (2.14), and waits 1 s at most: what comes later is in the next one. 6.10's `agents` never
  does. No `hears`: an agent stopped or deleted while the host was down is not in the rows of the next catch-up, and
  what is kept for it goes then. With no account added and no limit, it holds the rows, one watch a transcript and no
  timer.
- **Red:** the edge host runs `accounts`, no process of that name is started, and `accountState` is its alone to publish
  · a stop that counts publishes one `accountState: { show: 'choice', … }` and answers one `choices` row; its end
  publishes none · the same in the core's process, as on Windows · an old core (no feature): no choice · `stop` of
  another time: `STALE_STOP` · a guest: `OWNER_REQUIRED` for each of the seven · another account, with `owner: true` and
  no `accountOwner`: the same, its own test · what is published holds no name, email or path · picked by name: the
  agent's own account is `ALREADY_ON`; an agent on an API key, a local or an API model is `NO_ACCOUNTS`; a guest's
  harness is `NOT_YOURS`; none starts anything · the owner from another computer adds, lists and removes as here · two
  folders with one key: the second has `sameAs` · 32 accounts of long names: under 20 KB · a new cooldown, its end, a
  name and an order go to the exchange, and one heard from it is not sent on · `rename` and `order` asked by another
  computer are sent on like one asked here · a list with the other machines asked 2 minutes ago has the name one of them
  changed since; with one that doesn't answer, it comes after 1 s · a store, door, identity or exchange that rejects is
  one log line by kind each, and no promise is left to end the host · with `accounts` down, `agent_create` works.
- **As built, the switch's half:**
  - **The row** has one `accountState`: how the switch goes or ended, before the choice it was for. A later stop's choice
    takes its place. `accounts_choices` leaves out an agent whose switch is under way, and has a refusal's `why` in
    `state`, with the choice still there.
  - **A stop** is worked once the core says it can move an agent (`moves`), the other computers were asked (10 minutes) and
    every account here was read. An agent's end drops its choice, but not the end that its own switch makes.
  - **`accounts_switch`:** `wait` and `dismiss` both take the line away, also a refusal that was read, and answer at once.
    `wait` then has Claude Code wait too: `menu` is the rows of its limit menu as the app was told them. The door reads the
    question that is open now, as it does before it closes the menu: only where that is the menu with those very rows, and
    takes no free text, is its second row answered, and the core types it only where the pane shows them still
    (`waitAtLimitMenu`, `accounts/coreDoor.ts`). With no such menu, or another one by then, nothing is typed. `dismiss` never asks the engine
    anything. `back` is for `lab_refused` alone. Such a conversation is not offered again. A tap on a stop that is over is `STALE_STOP`; a second one is `ALREADY`.
    `switch` without `to` is `INVALID_REQUEST`. With a `to` that the choice doesn't offer any more it is `STALE_OFFER`: nothing
    is asked of the agent, a refusal that named the old account goes, and the row has the choice as it is now.
    Picked by name: `NOT_FOUND` for an agent that doesn't run or an account that isn't there.
  - **A turn's end** comes from the daemon's own push to tools (`agents_watch`), by one line for the agents whose switch has
    something to say (`accounts/turns.ts`): no new line in the core. What ended before an agent was followed is looked at.
    An answered question wakes a switch that waits too, as it may start no turn.
  - **The service starts again, or the core does:** `switcher.resume`, with the agents there are then. Until the core has
    found an agent again it has it as stopped, so its switch waits for the word that it runs (`back`).
  - **A refusal of the lab's:** the agent stays on the new account and the row offers the way back, for Claude Code and
    Codex, at a screen, at the message or at the first turn. An engine that comes back in another conversation stays there
    too, as the core restarts no agent in a conversation that its row is not in: `unsure`, and nothing is told to go on.
  - **A choice** is for one conversation: it goes once its agent is in another one.
  - **The limit menu:** the core keeps its question for about 3 s after it was closed. The door waits for that.
  - **`accounts_remove`** answers `IN_USE` for an account that an agent is on its way to. An account that is being taken
    off, or was signed out while the conversation was copied, is none to go to: who is signed in there is asked again
    before the agent is closed.
  - **A message on its way:** a look (`agent_close`, `inspect`) says `inputUnderWay`, by what the core asks before it stops
    an engine too. The agent is looked at once more right before it is told to go on: its conversation shows a message only
    once the engine has taken it.
  - **A pick of the account in use** ends no agent's choice. Only a pick for that agent does.
  - **The continue message** is sent within 30 minutes of the restart, or not at all: an agent that was closed meanwhile
    and is opened the next day doesn't start to work by itself.
- **Depends on:** 2.2 to 2.15, 2.23. **Effort:** xhigh (concurrency, security).

### Task 2.17: The relay's seal

- **Files:** `src/lib/e2ee/applicationFrames.ts`, `applicationFrames.spec.ts`; `desktop/lib/e2ee/envelope.dart`,
  `desktop/test/e2ee/encrypted_down_types_test.dart`; `mobile/lib/e2ee/envelope.dart`,
  `mobile/test/e2ee/strict_down_test.dart`.
- **Red:** the seven `accounts_*` requests, `claude_profiles_list`, `claude_profile_link` and their results are sealed
  both ways on all three; each in the clear over the relay is `E2EE_REQUIRED`, as the gateway answers any type today ·
  `engine_sign_in`, which the CLI and the phone seal today, is on the Desktop's list too.
- **Depends on:** none. **Effort:** high. Not `e2ee/core.ts`, whose hash is pinned.

### Task 2.18: The fake engines

- **Files:** `e2e/harness/fakeEngine.mjs`, `e2e/harness/fakeEngineAccounts.mjs` (new, imported by it), its spec.
- **Produces:** a home's identity from `<home>/fake-account.json` (made-up), answered by `auth status --json`, `codex
  login status` and `codex app-server` (`account/rateLimits/read`); `logout` that removes it, and that hangs or fails by
  a file in the home; a sign-in as the real ones do it, with the pinned clients, that ends by itself after 60 s:
  `auth login --claudeai` prints the opaque page, hands `BROWSER` the `localhost` one, and takes its redirect or a code
  on its input, exit 1 for a wrong code or a redirect with another `state`; `login` and `login --device-auth` remove the
  identity first, then take the redirect on 1455 or 1457, or print the page and code in colour and end once
  `<home>/fake-approved` is there; each then writes the identity `<home>/fake-next-account.json` names;
  `!limit [five_hour|weekly|model]` for both engines with the typed fields, and `!limit old` with words alone; Claude's
  menu after it; a resume under another account that draws the account screen unless
  `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1`; refusing a resume, an organization's refusal, and Codex's refusal at the first
  turn, each by a file in the home; the model and the effort of the main agent and of `!spawn`ed ones printed at a
  resume.
- **Red:** each, by running the script directly.
- **Depends on:** none. **Effort:** high.

### Task 2.19: End to end, the switch

- **Files:** `e2e/accountSwitch.e2e.ts`, `e2e/harness/accounts.ts`.
- **Tests**, both engines where both apply, driven by `LocalClient` alone: a limit, `accounts_switch`, the same pane,
  agent and session id on B, one `Continue where you left off. Use the same models as before, subagents too.` in B's
  transcript · the limit menu open · unsent text · background commands · a message queued before the tap, and one sent
  during the restart · a turn begun between copy and stop, and a `/resume` of another conversation there · a resume that
  fails, and one that comes back as another conversation · another copy in B · A to B to A · a forked Codex thread ·
  Claude's account screen not drawn on B, nor at its next restart · an
  organization's refusal · an `apiKeyHelper` in A's `settings.json`: no choice; in B's: B is skipped, also when it is
  added between the choice and the tap · B at its limit by a reading newer than the choice: no file of the conversation
  in B, the agent still on A · Codex's refusal at launch and at the first turn, then `back` · a skill, an agent and an
  MCP server of System default used on B, and one of Harness's connections there · the same models for the agent and its
  subagents · picked by name with no limit: an idle agent moves with no message, a working one at its turn's end, whole.
- **Depends on:** 2.16, 2.18, part 1. **Effort:** high.

### Task 2.20: End to end, the edge host, two machines and who may ask

- **Files:** `e2e/accountSwitchEdges.e2e.ts`.
- **Tests:**
  - the edge host killed at each saved step, where the core never restarts, and then the whole daemon: one engine, the
    row's home right, no second message, no half file left, and the choice or the line on the row again;
  - with `HARNESSD_TEST_FAULTS=accounts`: the host's other services answer, and a limit rings as today;
  - with `HARNESSD_SERVICE_HEAP_LIMIT_MIB=128`, a third of the host's own: a switch with a 100 MB transcript, and a 200
    MB setup into a folder Harness made. The host is started once, `fs_list_dir` and `usage_read` answer during both,
    and the most it holds resident, read with `ps` each second, is at most 64 MiB over what it held just before (read
    whole, either would add 100 at least);
  - `startFleet`: A's cooldown reaches B, B's restart asks for it, one B set aside stays aside, an unlinked machine gets
    nothing; renamed and dragged on A, then on B while A is down: both lists are the same, name, order and number, once
    A is back; removed on A, the account is on B as it was;
  - a tool that sends a folder not listed is refused for both engines and changes nothing.
- **Also measured, no test:** the edge host's idle memory and CPU before and after. `e2e/footprint.e2e.ts` as it is, on
  the part's base and on its head, on one machine, one after the other: the `harnessd-edge` line and the total, in the
  pull request and in the comment above `SERVICE_HOSTS.edge`.
- **Depends on:** 2.16, 2.18, part 1. **Effort:** xhigh.

### Task 2.21: End to end on Windows

- **Files:** `e2e/accountSwitchWindows.e2e.ts`, `vitest.e2e.windows.config.ts`.
- **Tests:** with `startWindowsDaemon`, where the service runs in the core's process: a switch while the old engine
  holds its transcript open; another agent's typing goes on while 100 MB is copied; a folder with a space; a path over
  260 characters; the old folder's files unchanged; an account added, signed in by a redirect and by Codex's one-time
  code, and removed, with no console window.
- **Depends on:** 2.16, 2.18, 2.27, part 1. **Effort:** high.

### Task 2.28: End to end, a sign-in on another computer

- **Files:** `e2e/accountSignIn.e2e.ts`.
- **Tests**, two machines (`startFleet`), A asking B through the relay as the Desktop does. It needs no part 1:
  - Claude Code: `accounts_add`, the page, its redirect, `done`, and B's list names the account with its usage. The same
    with a pasted code. A wrong code fails, and a new sign-in then works;
  - Codex by the one-time code, and `Sign in again` left unfinished: that account is signed out, no other is;
  - through all of it B's System default and everything on A stay as they were;
  - B's edge host killed while the page is open: the look and the redirect answer `SIGN_IN_EXPIRED`, no login starts,
    and a new one works; the relay dropped meanwhile: the redirect sent again is handed over once;
  - `Cancel`, then `accounts_remove`: the folder signed out, its files there, nothing of it on the list;
  - a guest asks: refused. Both machines' logs hold no page, code, `state`, email or folder.
- **Depends on:** 2.15 to 2.18, 2.25, 2.26, 2.27. **Effort:** high.

### Task 2.29: The weekly guard reads the one-time code page (its own pull request, after part 2)

- **Files:** `cli/scripts/lib/signInPins.ts`, `cli/scripts/sign-in-pins.ts`, `cli/src/scripts/signInPins.spec.ts`;
  `scripts/sign-in-pins-result.py`, `scripts/tests/test_sign_in_pins.py`; `.github/workflows/codex-hook-trust.yml`
  (`codex-device-*` in the report's list of words, and the comment).
- **Code:** the guard's container has no network, where `codex login --device-auth` ends with exit 1 and prints no page.
  So the guard serves a stand-in issuer on that container's loopback, which gives a made-up code, and starts the login
  with Codex's own `--experimental_issuer`. The output goes through 2.27's `deviceSignInOf` with that issuer. This holds
  the words, the path and the code's form; the real host is held by the page `codex login` prints, which the guard reads
  already and which comes from the same default issuer.
- **Red:** a page and code as 0.178.0 prints them pass · another path, another code form, and no page are `path`, `form`
  and `none` · the verdict needs all four pages: three, as today's file has, are no verdict · a failed one is
  `codex-device-<check>` in the issue's words.
- **Depends on:** 2.27. **Effort:** high.

### Task 2.22: Docs (one commit)

- **Files:** `cli/AGENTS.md` and `cli/src/services/AGENTS.md` (`accounts` in the edge host's row of each process table),
  `docs/cli.md` (a section "Accounts": files, what is copied, what never is, what is the same on every linked computer
  and what isn't, how a sign-in from another computer goes).
- **Depends on:** 2.16, 2.27. **Effort:** medium.

---

## Part 3: the dials, and the counters

**As built (#5661),** where it differs from the tasks below:

- The rows between computers came first, in #5733, so 3.8 is small: the limit's row goes as the menu's row does, and a
  pick comes back as `notice_answer` to the agent's computer, whose own service switches. No `limit` on a card.
- The service tells the devices' listener a bare `limits`, and the devices read `accounts_choices` then and as they start
  (`services/devicesLimits.ts`). It has each choice's `engine`, and beside `choices` a list `refused`: the switches the lab
  refused, with the way back.
- `codexQuota` and the plugin's report stay: they are the row of a limit the service has no word of. The choice takes that
  row's place, and its ring, whichever comes first.
- A row carries the times it says (`times`), and the dial's own computer says them in its clock. An older computer shows
  the row's words as they came.
- The round dial opens the row by `question.read` and answers by `answer.reviewed`, which the devices take as a press on
  the row: nothing of it reaches the pane.
- `account_offered_<claude|codex>` counts a stop that was offered another account, beside 3.1's names.

The real Claude Code check it waited for has passed ([a person's check](#a-persons-check)).

### Task 3.1: The counter names, backend first

- **Files:** `backend/src/types/productUsage.ts`, `backend/src/lib/productUsage.test.ts`;
  `cli/src/lib/productUsageContract.ts` (the copy), `cli/src/lib/serviceMetrics.ts`.
- **Produces:** `PRODUCT_USAGE_ACCOUNT_METRICS`:
  `account_switch_<claude|codex>_<tap|agent|auto>_<done|went_back|refused|server_refused|no_account>` (30 names, written
  out) and `account_all_limited_<claude|codex>`. `agent`'s are here already, so the backend is deployed once for parts 3
  and 6.
- **Red:** the backend takes each of the 32 and refuses `account_switch_claude_tap_other`; the copy test holds.
- **Depends on:** none. **Effort:** medium. The backend is deployed before a CLI that sends them is released.

### Task 3.2: The counts

- **Files:** `src/services/accounts.ts`, `accounts.spec.ts`.
- **Red:** each `SwitchEnd` by engine and by `SwitchBy` is one `core.count`; a second tap, and an ask refused before it
  was queued, count nothing;
  `account_all_limited_*` once a stop. Log lines and counts hold no id, name, email or path.
- **Depends on:** 3.1. **Effort:** medium.

### Task 3.3: The choice as a Needs you row

- **Files:** `src/cable/needs.ts`, `needs.spec.ts`; `src/accounts/lines.ts`, `lines.spec.ts`;
  `src/accounts/__fixtures__/lines.json` (code, names and reset to the line, which the Desktop's and phone's tests read
  too).
- **Produces:** `choiceLine(choice, clock): string` · `fitLabel(text, 41): string` (bytes, never half a character) ·
  `Needs.choice(agentId, ask: { stop: string; line: string; opts: { key: 'stop' | 'wait'; label: string }[]; rings():
  boolean }): 'rang' | 'quiet' | 'same'` · `Needs.choiceClosed(agentId, stop?)`.
- **Code:** the firmware knows the keys `stop`, `wait` and `upgrade` and draws any 1 to 3 labels, so `Switch to <B>`
  goes as `stop` and the other as `wait`. No firmware change. That other is `Wait till 3:45 pm` while Claude Code's own
  menu is open, and is sent to the service as `wait` with the menu's rows; else it is `Not now`, sent as `dismiss`. A pick
  does what its label said as it was picked.
- **Red:** each line of Global Constraints from its code; one command reads `1 background command will stop` · one row
  for a stop, in place of the quota row and of Claude's limit menu, whichever came first, with one ring · with no choice
  for that agent, both are as today · a name of 60 bytes is cut to a 41-byte label on a letter · a dial without
  `needsPick` gets the line, no choices · `none` has that other alone, never `Use Codex`: the handoff runs in an app · the
  choice gone: the menu's row does not come back for an answered menu.
- **Depends on:** 2.23. **Effort:** high.

### Task 3.4: The devices take pane stops from the service

- **Files:** `src/services/devicesListener.ts` (handler `accountStop`: `{ agentId, quota: QuotaStop, stop: string | null
  }`, or its end), `devices.ts`, their specs; `src/services/accounts.ts` (`tellDevices` at each change),
  `accounts.spec.ts`.
- **Code:** a frame part is not told to other services (`core/agentLife.ts` `view`), so the service posts to the
  devices' own listener. The devices read the names from `accounts_choices`, also as they start, through `openDaemon`,
  and send a pick as `accounts_switch`, with `to`, the account the row named, and `mayEnd`, the count of background
  commands its line says will stop.
  `codexQuota` and the plugin's report for a session in a pane go. `limitMenuAsked` stays: it is how the menu's row
  gives way, and a menu with no failed turn behind it keeps today's card. The dials of the person's other computers are
  3.8's. Devices that run in the core's process with no listener (a data folder too deep for a socket) lose the pane's
  quota row with their two readers: known, and left.
- **Red:** a pane's stop rings once with the service's word and not from the transcript card or the plugin's report · a
  stop that does not count (credits, team, API key) still shows today's quota row, from the service's word · a pick
  sends one `accounts_switch`; on two dials, one · after the switch the same agent's other open card is still there and
  answers · devices started after the stop show it · an offer rings by its `stop`: after the service restarts, one that
  still counts goes off the row for a moment and comes back with the same `stop`, with no second ring, also when the
  devices restarted between · an outside session is as today.
- **Depends on:** 3.2, 3.3. **Effort:** xhigh (concurrency).

### Task 3.8: The limit and the choice on the dials of the person's other computers (before 3.5)

**Today,** read in the code: a quota stop's row is made only where its agent runs (`codexQuota` and the plugin's report
look at this computer's agents). A dial elsewhere gets the failed turn's card, or Claude Code's limit menu as a plain
question, and no row in Needs you. So the plain row, with no choice, has the same gap, and goes the same way here.

- **Files:** `src/cable/noticeFrames.ts`, `noticePosts.ts`, `remoteNotices.ts`, `needs.ts`,
  `src/services/devicesNotices.ts`, `devices.ts`, `accounts.ts` (`tellDevices`), and their specs.
- **Consumes:** the way of a notice's card (#5597); `readAccountDialHosts` (`lib/accountDial.ts`), `wakeDevices`
  (`devices/notice.ts`); 3.4's row.
- **Produces:**

```ts
// On NoticePostCard: the card stands for a usage limit. `choice`: only when there is one.
limit?: { choice?: { stop: string; to?: string; mayEnd?: number; opts: { key: 'stop' | 'wait'; label: string }[] } }
// NoticePosts: a row made or changed. Nobody waits for its answers.
row(card: NoticePostCard, restored: boolean): void
```

- **Code:**
  - **The row is a card to the other dials.** The agent's computer is its home. Its devices send every limit row they
    hold, in a pane or outside one, to the account's dial hosts as `notice_post`: the row's line, its id without the
    `u`, the kind `waiting`, and `limit`. The rows are in what `NoticePosts` calls open, before the notices and within
    the 40, so a dial plugged in later, or a host that started again, gets them by its sync, with no ring.
  - **Changed** (another account to go to, its `why`): sent again, restored, so the same row has the new words. **Gone**
    (picked, waited, a message of the person's, the reset, ✕, the agent deleted): one `notice_close`, as for any card.
  - **The pick** is the request 3.4 sends here, asked of the agent's computer: `openDaemon(where, machineId)`,
    `accounts_switch { agentId, stop, action, to?, mayEnd?, menu? }`. `to`, with `switch`, is the account the row named as it
    was picked, never a newer one: it goes there or nowhere. One pick of a row at a time. `ok`, `ALREADY` and `STALE_STOP`
    take the row off here, and its home closes it everywhere. `STALE_OFFER` leaves it, with no line of its own: its home
    sends the same row with the new words. Any other answer, or none in 15 s, leaves it, with `Not
    sent: <computer> did not answer.`
  - **Reply and ✕** on it go back as a card's do, `notice_answer`, and `answerNotice` looks among the limit rows too:
    Reply by `quotaPin`, its words as they are; ✕ takes the row from every dial, and the apps keep the choice.
  - **One ring a stop.** The home asks the notify limits once, also with no dial of its own, and says it in `sound`. On
    the host, the failed turn's card of that agent within `QUOTA_TURN_MS`, and Claude Code's limit menu from there
    (`limitMenu` on its question) while it is open, give way to the row, whichever came first. That menu is not kept in
    `farOpen`, which would hide the row.
  - **Many at once.** A host answers `limited` past five posts in a second. Such a row is sent it once more, restored:
    it shows and doesn't ring.
  - **Drawn** by `remoteRow`: `act: 'm'` with its choices on a dial that picks; the line, with Reply, on one that
    doesn't; `<agent> · <computer>` under it.
  - **Devices that don't run.** On a computer with no dial, `tellDevices` finds no listener. When another linked
    computer has a dial, it wakes them as `notify` does, and tells them once more. With no dial in the account, nothing
    starts.
  - **Old and new.** An older host doesn't read `limit`: the line, with Reply, and no choice. An older home sends no
    row: as today. No new request, nothing in the core, and the same seal.
- **Red**, the home's side and the host's each with a fake of the other: a stop on a computer with no dial: one row and
  one ring on each dial elsewhere, with the choice; a credits stop and an outside session's: the row, no choice · the
  pick asks the agent's computer once and this one never; two hosts pick: one switch, counted once, as `tap`, on the
  agent's computer, and both rows go; the second gets `ALREADY` or `STALE_STOP` and says nothing · waited, answered on
  the phone, the person's message, the reset: gone on every dial · the account to go to changes: the same row, new
  label, no ring · it changes just before the pick: the old `to` is sent, nothing is switched, and the row stays with the
  new label · the computer doesn't answer: the row stays with its line, and picks again · the menu first, then the
  row, and the other way; the failed turn first, then the row, and the other way: one entry, one ring · a dial plugged
  in an hour later shows it without a ring · 12 agents stop in one second: 12 rows · no listener and a dial elsewhere:
  woken once, then told; no dial anywhere: not woken · a `limit` with a label of 42 bytes, three choices or a `stop`
  that isn't one: the whole post is refused · a post parsed by the code of before: a card with that line · a machine
  someone else shares, and another account: refused, and never sent to · no name, email or machine id in a log line.
- **Depends on:** 3.4. **Effort:** xhigh (concurrency, security).

### Task 3.5: Outside a pane, the account with room

- **Files:** `src/services/devices.ts`, `devices.spec.ts`; `src/services/accounts.ts` (`accounts_choices { engine, home
  }` answers `{ room: name }`), `accounts.spec.ts`.
- **Red:** an outside Claude Code or Codex stop adds `<B> has room` · none has room, or the session's home is not known:
  today's line · no choice, no switch, no cooldown.
- **Depends on:** 3.8. **Effort:** high.

### Task 3.6: End to end, the dial

- **Files:** `e2e/dialAccounts.e2e.ts`.
- **Tests:** with `FakeDial`, pick then Send switches the agent, and an older dial shows the line; the row goes at the
  person's message and at the reset; an open card outlives the switch · `startFleet`, a dial on A alone and no devices
  running on B: B's agent hits its limit, A's dial rings once and says which computer, pick then Send switches it on B,
  and the row goes · a dial on each: picked on both, one switch, and both rows go · a credits stop on B: its line on A's
  dial, no choice.
- **Depends on:** 3.4, 3.5, 2.18, part 1. **Effort:** high.

### Task 3.7: Docs (one commit)

- **Files:** `docs/product-measurement.md` (one row: how often a switch carries an agent on), `cli/AGENTS.md` (the
  devices row), `docs/cli.md` (a limit rings every dial of the account), `devices/harness-pro/docs/cable.md` (what a
  `needs.pick` row may be).
- **Depends on:** 3.8. **Effort:** medium.

---

## Part 4: Desktop and phone

An ASCII mockup of the screen, the strip's menu, the sign-in panel, the pane's line and ⌘K's subscription rows is
confirmed by the leader before 4.3, 4.16 and 4.18, as the design doc's checklist asks. The PO checks the lines of "Copy,
exact" with it.

### Task 4.1: The Desktop's account state

- **Files:** `desktop/lib/core/models.dart` (`Agent.accountState`), `desktop/lib/state/app_state.dart` (`agentsEqual`,
  the controller's wiring), `desktop/lib/accounts/accounts_models.dart`, `accounts_controller.dart`;
  `desktop/test/accounts_controller_test.dart`.
- **Produces:** `class AccountsController extends ChangeNotifier { List<EngineAccounts> of(String machineId);
  AccountChoice? choice(String machineId, String agentId); Future<void> refresh(String machineId, {String? id});
  Future<String?> update(…); add(…); remove(…); switchAgent(…); AccountUsage? usageOf(EngineAccount account); }`.
  `usageOf` is the account's newest reading, whichever computer took it, matched by `key`; with no key, that row's own.
  The future's string is the error to show.
- **Red:** a frame with `accountState` that differs is not equal, and reads `accounts_choices` once · a machine that
  answers `UNSUPPORTED` has no accounts and is asked again only after it reconnects · an older frame without the field ·
  a removed account drops its card · one account read an hour ago here and a minute ago there: `usageOf` is the newer
  for both rows; two with no key: each its own · the screen opened, and the app back in front: each computer's list is
  read again, so a name changed elsewhere shows.
- **Depends on:** 2.16, 2.17. **Effort:** high.

### Task 4.2: The lines

- **Files:** `desktop/lib/accounts/account_lines.dart`, `desktop/test/account_lines_test.dart`.
- **Red:** every case of `cli/src/accounts/__fixtures__/lines.json`, in 12 and 24 hours; someone who is not the owner
  gets `Switched accounts`.
- **Depends on:** 3.3, 4.1. **Effort:** medium.

### Task 4.3: Settings ▸ Agents ▸ Accounts

- **Files:** `desktop/lib/settings/settings_section.dart`, `settings_body.dart`, `settings_nav.dart`,
  `settings_compact.dart`; `desktop/lib/settings/sections/accounts/accounts_section.dart`, `account_row.dart`,
  `other_machines.dart`; `desktop/test/accounts_section_test.dart`, `settings_section_test.dart`.
- **Red:** per engine, System default first, not draggable and with no `Rename`; when its account has a name, `System
  default · Work`, then the count and search, then the rows; a drag sends `order` · a row's name, `This machine`,
  `Active`, organization and plan, percent used, `resets in 3h 11m`, refresh · one with no name of the person's, or a
  name with an `@`, also says `Account 2`, which is what agents call it · signed out `Sign in to see usage`, at its
  limit `Limited`, a folder that is gone `Folder not found` · the same account twice said once and dismissed for good, and
  on the row of any other `Same account as <A>` · `Other machines ›` has the same rows and menus, add, sign in and remove too ·
  one account on two computers: the same name, place and percent on both, and a rename or a drag on either shows on the
  other · a machine with no accounts service: the section says nothing for it · 200% text and a narrow window lay out.
- **Depends on:** 4.1. **Effort:** high.

### Task 4.14: The catcher (before 4.15)

- **Files:** `desktop/lib/accounts/redirect_catcher.dart`, `desktop/test/redirect_catcher_test.dart`.
- **Produces:**

```dart
/// Waits on this computer where a sign-in page returns to, for the one redirect that is that page's own.
class RedirectCatcher {
  /// Null when it can't be caught here: the page returns elsewhere, or its port is taken.
  static Future<RedirectCatcher?> listen(Uri page);
  Future<String> get caught;   // the whole redirect, once; never completes after close
  Future<void> close();
}
```

- **Code:** it binds 127.0.0.1 and ::1, as a browser may try `localhost` as either. 127.0.0.1 that can't be bound, or
  ::1 that another program holds, is a taken port: the code could reach that program. A computer with no IPv6 goes on
  with the first alone. The redirect counts only as a `GET` on the page's own path whose `state`, given once, is the
  page's. Anything else gets 404 and changes nothing. The caught one is answered with the line of "Copy, exact", with
  `no-store`, and both ports are closed.
- **Red:** caught on 127.0.0.1, and on ::1 · another `state`, two of them, none, another path, a `HEAD`, a `POST`: 404,
  and the right one after them is still caught · a page that has no `state`, or two: null · a port another program holds
  on either loopback: null, and nothing stays bound · no IPv6: the first alone · a redirect with `error` in place of a
  code is caught too, so that B's login ends, and the browser says `Not signed in.` · the second of two is not caught ·
  after `close` the port is free · the debug log holds the port alone.
- **Depends on:** none. **Effort:** xhigh (security).

### Task 4.15: A sign-in, from the Desktop's side

- **Files:** `desktop/lib/accounts/account_sign_in.dart`, `desktop/test/account_sign_in_test.dart`.
- **Produces:**

```dart
enum SignInStep { opening, browser, code, device, finishing, done, failed }
class AccountSignIn extends ChangeNotifier {
  /// [here]: the machine is this computer. [ask]: one `engine_sign_in`, 40 s at most. The rest: a test's own.
  AccountSignIn({required String engine, required String accountId, required bool here, required SignInAsk ask,
      Future<bool> Function(Uri) open = openInBrowser, Future<RedirectCatcher?> Function(Uri) listen = …, …});
  SignInStep get step; String? get userCode; String? get failure;   // the failure's code or the engine's own line
  Future<void> start(); Future<void> openPage(); Future<void> copyLink(); Future<void> submitCode(String code);
  Future<void> cancel();
}
```

- **Code:**
  - Every request names the account and no `engine`, and only the first has `start` (2.25). It looks every 2 s until the
    end, 15 minutes at most: on this computer, and by a one-time code, nothing else says that it is done.
  - **Another computer:** it listens first, then opens the page. A redirect caught is sent until an answer comes, every
    2 s for 2 minutes: B hands it over once, however often it arrives.
  - **This computer:** it never listens, as the login holds that port. It opens the page unless the answer says
    `opened`, as Codex's does on macOS and Windows; `Open again` always opens it.
  - **Not caught here,** or `Copy link`: Claude Code gives `codeUrl` and shows the field, and goes on listening if it
    could. Codex starts again with a new id and `device`; its page is opened or copied only by a click. On this computer
    too `Copy link` goes this way, as a link opened elsewhere can't come back here.
  - `Cancel`, leaving the screen and a failure close the ports at once. `cancel` is sent once and not waited for: a
    machine that is away ends the login itself at 15 minutes. So it does when the app is quit.
- **Red:** another computer: bound before the page opens, the redirect sent with the same id, `done` · this computer:
  nothing bound, one page opened; with `opened`, none · a taken port: Claude Code's field with `codeUrl` open, Codex's
  code with a second start and no page opened · `Copy link` for each, on this computer and another · the line drops
  while the browser is open: the redirect is sent again and once it is answered no more · `SERVICE_UNAVAILABLE` is asked
  again; `SIGN_IN_EXPIRED`, a refusal and a wrong code are `failed`, and `start` then begins anew with a new id ·
  a window that is hidden meanwhile changes nothing · `cancel` at each step: ports free, one `cancel` sent, no look
  after it · no answer for 60 s at the start, and 15 minutes: `failed` · a browser that does not open says so, and the
  link can still be copied · what the app logs holds no page, code or `state`.
- **Depends on:** 4.14; 2.25, 2.26 and 2.27 for the answers. **Effort:** xhigh (concurrency).

### Task 4.16: The sign-in panel

- **Files:** `desktop/lib/settings/sections/accounts/sign_in_panel.dart`,
  `desktop/test/account_sign_in_panel_test.dart`.
- **Consumes:** `AccountSignIn`; the spec's sketch, word for word.
- **Red**, one for each step: `browser` has `Open again` and `Copy link`, which says it copied · `code` has the field,
  focused already, and Enter sends it · `device` has the code, large enough to read across a desk, `Copy` and `Open
  page` · `finishing` has `Close` in place of `Cancel`: B finishes it, and the row shows what came of it · `failed` has
  its line of "Copy, exact" with the machine's name, `Try again` and `Close` · Escape is `Cancel` · `done` closes it ·
  the title names the engine and the machine, this computer too · VoiceOver reads the code letter by letter · 200% text,
  a narrow window, light and dark.
- **Depends on:** 4.15. **Effort:** high.

### Task 4.4: Add, sign in, rename, remove

- **Files:** `desktop/lib/settings/sections/accounts/add_account.dart`, `account_menu.dart`;
  `desktop/lib/accounts/accounts_controller.dart` (`signIn(machineId, account)`, which makes an `AccountSignIn`);
  `desktop/test/accounts_actions_test.dart`.
- **Consumes:** 4.3's `AccountRow(menu: …)` slot and `AccountsSection(addAccount: …)` slot; 4.16's panel.
- **Red**, each on this computer and on another: `Add account` offers `Sign in`, `Use a folder…` and the folders found ·
  `Sign in` asks `accounts_add` once, then opens the panel with that account; pressed twice, one account · `Use a
  folder…` is this computer's own folder picker, and on another computer the list of the folders found there · ⋯ has
  `Use`, first, where the status bar's menu would offer it, `Rename`, `Sign in again` and red `Remove…`, which confirms ·
  System default's has `Use` alone, also while it is signed out · `Sign in again` on a Codex account that is signed in
  asks first, `This signs <A> out until you finish.`; on one that is signed out, and on Claude Code, it does not · at
  `done` the list is read with `refresh` for that account, and the row shows its name and usage, or `Same account as
  <A>` · cancelled: the row stays, `Sign in to see usage` · `IN_USE`, `SIGN_OUT_FAILED`, `NOT_FOUND`, `INVALID_PATH` and
  `TOO_MANY` each say their line · a machine shared by someone else has none of it.
- **Depends on:** 4.3, 4.16. **Effort:** high.

### Task 4.5: The status bar

- **Files:** `desktop/lib/widgets/workspace_subscription_usage.dart`, `desktop/lib/usage/models_menu_controller.dart`,
  `desktop/lib/screens/swarm_screen.dart` (`_openSubscription`
  and its two callers), `desktop/macos/Runner/SwarmTitlebar.swift` (the accessibility label alone);
  `desktop/test/workspace_status_test.dart`, `models_menu_test.dart`.
- **Red:** 27% left reads `73%` used, and no string in the strip, its menu or its detail says left or remaining; ⌘K's
  rows say left (4.18) · the tones keep their thresholds (80 and 95 used) · a click lists the engine's accounts with
  `Use <B> on this machine` and `Manage accounts…`, and no longer opens ⌘K (`_openSubscription` goes) · the percent is
  the account's newest reading on any computer (4.1) · unknown is never 0% or 100%.
- **Depends on:** 4.1. **Effort:** high.

### Task 4.6: The choice on the pane and in Needs you

- **Files:** `desktop/lib/accounts/account_note.dart`, `desktop/lib/widgets/terminal_panel.dart` (one call beside
  `_namedStateNote`), `desktop/lib/state/notification_inbox.dart`; `desktop/test/account_note_test.dart`.
- **Red:** `choice` shows the line with `Switch to <B>` and `Not now`; `none` with `Not now` and, with `codex: true`, `Use
  Codex`, which opens today's change-agent handoff · `Not now` is `Wait` while the pane's question is Claude Code's own
  limit menu, told by all three of its rows, and a press does what the button said, whatever opened or closed since ·
  background commands add their line and the tap sends that count as `mayEnd` · each `why` its line · `waiting` has `Cancel`, which sends `cancel` · `moved` shows until the next turn · the same
  stop is one entry in Needs you and one alert, gone on every window once answered; the entry says it under the agent's
  name and place, `<A> hit its limit` or `Every Claude account hit its limit` (#5745) · someone else's shared pane shows
  `Switched accounts` and no buttons · an agent on another computer: the same line and buttons, and the tap asks that
  computer · VoiceOver reads it.
- **Depends on:** 4.2. **Effort:** high.

### Task 4.7: New agents on the Desktop use the account in use

- **Files:** `desktop/lib/state/app_state.dart` (`createAgent`; `addClaudeAccount`, `newClaudeAccountFolder` removed),
  `desktop/lib/state/swarm_search.dart` and `desktop/lib/screens/swarm_screen.dart` (its `Add Claude account…` goes to
  the Accounts screen), `desktop/lib/state/new_harness.dart`, `desktop/lib/widgets/new_agent_dialog.dart`;
  `desktop/test/agent_change_test.dart`, `new_agent_codex_profile_test.dart`, `claude_account_folder_test.dart`.
- **Red:** a create with no account picked carries `newAgents`' folder, System default's carries none · one picked by
  hand wins · the folder gone, or no answer after a few tries in 10 s: held with its line of "Copy, exact", and nothing
  is created, a tab neither; a task from ⌘B or a dial is then in New Harness · `UNSUPPORTED`: no folder, and it starts ·
  Retry on a clone tile asks for the account again.
- **Depends on:** 4.1, 4.5 (both edit `swarm_search.dart`). **Effort:** high.

### Task 4.8: `harness new` and `harness ensure` use it too

- **Files:** `src/agentClient/accountInUse.ts`, `accountInUse.spec.ts`; `src/lib/newCommand.ts`,
  `src/agentClient/ensure.ts` and their specs; `docs/cli.md`.
- **Produces:** `accountInUse(daemon: Pick<Daemon, 'request'>, engine: string): Promise<{ claudeHome?: string;
  codexHome?: string }>`, `{}` after 2 s or on any error.
- **Red:** the payload carries it, from an agent's shell too; a profile flag wins; another machine's is asked of that
  machine.
- **Depends on:** 2.16. **Effort:** high.

### Task 4.9: The phone's account state and lines

- **Files:** `mobile/lib/core/models.dart`, `mobile/lib/state/app_state.dart` (`agentsEqual`, `createAgent`),
  `mobile/lib/accounts/accounts_controller.dart`, `account_lines.dart`; `mobile/test/accounts_controller_test.dart`,
  `account_lines_test.dart`.
- **Red:** as 4.1, 4.2 and 4.7, on the phone.
- **As built:** its alert part is #5791, with 4.10. `createAgent`, a new agent on the account in use, comes with 4.11.
- **Depends on:** 2.16, 2.17, 3.3. **Effort:** high.

### Task 4.10: The choice on the phone

- **Files:** `mobile/lib/accounts/account_choice_card.dart`, `mobile/lib/phone/phone_status.dart`, `terminal_page.dart`,
  `phone_search_results.dart`, `mobile/lib/notify/agent_announcer.dart`, `limit_notice.dart`;
  `mobile/test/account_choice_test.dart`, `mobile/test/notify/limit_notice_test.dart`.
- **Red:** the agent's row says the line, Needs you lists it, the terminal page has the two buttons, one tap sends one
  switch, and it closes when another device answered · a `waiting` one, asked elsewhere, has its line and `Cancel` · a
  notice names the agent and no account, and comes once for each limit.
- **Depends on:** 4.9. **Effort:** high.

### Task 4.11: The phone's Accounts page

- **Files:** `mobile/lib/phone/accounts_page.dart`, `settings_page.dart`, `usage_page.dart` (percent used);
  `mobile/test/accounts_page_test.dart`.
- **Red:** per machine and engine: the accounts, percent used, `Use on this machine`, the order and `Rename`; the same
  name, order and newest percent for one account on two computers; no sign in, add, remove or automatic toggle, and the
  line of "Copy, exact" that says where the first three are.
- **Depends on:** 4.9. **Effort:** high.

### Task 4.18: ⌘K ▸ Models switches a pane, or sets the account for new agents

- **Files:** `desktop/lib/models/model_search_catalog.dart`, `desktop/lib/state/swarm_search.dart`,
  `desktop/lib/screens/swarm_screen.dart`, `desktop/lib/widgets/swarm_switcher.dart`,
  `desktop/lib/widgets/swarm_resource_preview.dart`, `desktop/lib/accounts/accounts_controller.dart` (`switchAgent`
  with an account, `cancelSwitch`); `desktop/test/models_accounts_test.dart` (new), `model_search_catalog_test.dart`,
  `agent_change_test.dart`.
- **Consumes:** `AccountsController` (4.1), `accounts_switch { agentId, to, mayEnd? }` and `accounts_update { engine,
  action: 'use' }` (2.16), `waiting` on the pane (4.6). No new request.

```
Subscriptions                              pane: Builder12 · Claude Code
● Personal        · Anthropic    71% left · resets 3:45 pm
  Work            · Anthropic    93% left · resets Mon 9:00 am  [Switch this pane]
  Team            · OpenAI       Limited · resets 6:10 pm
```

**Today, and what takes its place.** The chip and ⌘: open the same list, bound to the focused pane either way, so the
code can't tell them apart (`_openPaneModels` calls `_toggleModels`). Rows come from `usage_read`, one for each account
over all machines, titled by the lab and the email.

| A subscription picked | Today | After |
|---|---|---|
| From the chip, the pane on its own login | Nothing happens, for Claude Code and Codex | Another account: the pane switches |
| From the chip, the pane on a local, shared or API model | The pane goes back to its own login | The same, on its own account's row. Other accounts say `Back to <A> first` |
| From ⌘K alone | As from the chip, on the focused pane | The account for new agents. No pane changes |
| From the status bar (`_openSubscription`) | Opens this list at that row | Gone: 4.5's menu picks, by the same call as ⌘K |
| `&` ▸ the same engine's other account | A **new** conversation, told about the old one | Gone where the chip switches the agent (`AccountEngine.switchesAgents`), which keeps the conversation: so not yet for Codex. Another engine's accounts stay there |

- **Code:**
  - **Who asked:** `_openPaneModels` passes its pane on, and the picker keeps it until it closes. ⌘:, ⌘K and the menu
    pass none. Local, shared and API rows do as today from each.
  - **Rows:** from the chip, the accounts of the pane's machine; alone, this computer's, under `New agents · <machine>`.
    The name is the one the pane and its buttons say (`System default`); the Accounts screen's in full heads the preview
    and is found by a search. `●` is the pane's account from the chip, and the account
    in use alone; a pane on another model has its `●` there. The status is never `Use` in place of the figures.
  - **Which account a pane is on:** its computer says (`accounts_list { agentId }` → `{ agentId, account }`), asked as
    the chip opens the list and when the agent's home or conversation changes while it is open; the mark moves then,
    and the selection with it where the person has chosen no row. Until it is known no switch is offered.
    `NOT_KNOWN_YET`: it has neither yet, and could be one started by hand in any account's folder. The agent's row
    alone doesn't tell it: the id is of the place a folder leads to, and Codex's own folder is written out. `null` is
    no account. Not told: matched by the row's folder, and with none on the row it is not taken for System default's.
    Where none fits, no row has `●`, and a pane on another model goes back by a row of its own, `Its own account`.
  - **From the chip:** the accounts of the pane's engine alone. One at its limit says
    `Limited`, one signed out `Not signed in`: no button. None either on one with an API key, on the pane's own account
    in a second folder, or where the pane's own has an API key: its computer refuses each. Alone, one at its limit can be
    picked, as in the status bar.
  - **The model** (Opus, Sonnet) is not picked here: the switched agent keeps its own, and `/model` stays in the engine.
  - **Answers.** Idle: the picker closes and the pane says `Switching to <B>…`. Working: it closes and the pane says
    `Switches to <B> when this turn ends` with `Cancel`. Unsent text: it stays open with `Send or clear your text
    first`. Background commands: it stays open with `2 background commands will stop`, the button is `Switch anyway`,
    and that sends `mayEnd: 2`. Any other refusal: its line, and it stays open.
  - A pane on another computer asks that computer. A pane someone else shared has no account rows. A machine whose CLI
    has no accounts service keeps today's rows and today's pick.
- **Red:**
  - click-through: the chip of a Claude Code pane, `Work`, `Switch this pane`: one `accounts_switch` with that pane's
    agent and `Work`'s id, no `accounts_update` and no `agent_retarget`; the pane's line follows the frame;
  - click-through: ⌘K, `Models`, `Work`, `Use`, with that same pane focused: one `accounts_update` `use`, no
    `accounts_switch`, and the next new agent carries `Work`'s folder;
  - rows: two Claude accounts read `Personal` and `Work`, each with the lab, its own percent left and reset, from the
    account's newest reading (4.1); `●` on the right one from each entry; `Limited`; `unknown` is never a percent; no
    row holds an email of a named account;
  - a pane on a local model: its own account's row brings it back by today's `clearGrid`, another's is off with its
    reason · Codex the same · a local model picked from each entry: as today, test by test;
  - the focused pane changes, closes or gets another agent while the list is open: the pick changes nothing;
  - working, unsent text, background commands, each refusal: as under "Answers" · picked twice fast: one request, and
    another one picked before the answer: the last counts, also right after `Not now` or `Cancel`;
  - the pane on another computer: asked there, its accounts listed · a shared pane: no account row · an older CLI:
    today's rows and pick;
  - `&` on a Claude Code agent: one Claude Code row, `Current agent`; its Codex accounts as today · on a Codex agent:
    all as today, its own other accounts too, each a new conversation.
- **Depends on:** 4.1, 4.5, 4.6, 4.7 (all edit `swarm_search.dart` or draw its line). **Effort:** high.

**The phone's twin,** for the record, not changed: Find's `:` lists the agent's own subscription as one row (lab,
percent, account), and a tap on it only brings an agent back from a local model. The model sheet on the terminal page is
turned off (`kModelSheetEnabled`). So the phone switches an agent at its limit (4.10) and sets the account for new ones
(4.11), and has no switch of a pane by hand.

### Task 4.12: Click-through on the Desktop

- **Files:** `desktop/test/accounts_flow_test.dart`.
- **Test:** as a person does, against a fake daemon: Settings ▸ Accounts, `Other machines ›`, `Add account`, `Sign in`,
  a stand-in browser that sends the page's redirect to this computer's real port, `Signed in`, the row appears; the same
  for Codex with the port taken, by its one-time code; then on this computer: add, drag it, `Use` it from the status
  bar, a new agent carries it, an agent hits its limit, `Switch to <B>`, the pane's line; then its model chip, the first
  account, `Switch this pane`, and the line again.
- **Depends on:** 4.4, 4.5, 4.6, 4.7, 4.18. **Effort:** high.

### Task 4.13: The design doc and its gallery

- **Files:** `desktop/design/desktop-design-system.md` (the footer's percent used, the account row, the sign-in panel,
  the pane's two-button note; that a click on a subscription opens its menu, no longer Models; that the chip's Models
  list is that pane's while ⌘:'s sets new agents' account, and its subscription rows),
  `desktop/design/workspace-status-bar.md`, `desktop/test/elements_gallery_test.dart`,
  `desktop/test/goldens/elements/accounts-{light,dark}.png`, `docs/app.md` where Settings is described.
- **Red:** the gallery test asks for the `accounts` section's pictures.
- **Depends on:** 4.3, 4.4, 4.5, 4.6, 4.18. **Effort:** medium.

---

## Part 5: automatic

### Task 5.1: The setting, backend first

- **Files:** `backend/prisma/schema.prisma` (`switchAccounts Boolean?`), `backend/src/lib/experimentalSettings.ts`,
  `backend/src/routes/experimentalSettings.ts`, `experimentalSettings.test.ts`.
- **Red:** an account from before reads `switch_accounts: false`; PATCH turns it on, for that account alone, and
  publishes `desk_changed`.
- **Depends on:** none. **Effort:** high.

### Task 5.2: This computer's copy

- **Files:** `src/lib/agentSettings.ts` (the [five lines](#lines-in-core-files)), `src/agentClient/settings.ts`, their
  specs, `docs/cli.md`.
- **Red:** `harness settings switch-accounts on` is refused to an agent without the person's yes, and its question holds
  the warning line; a copy from before reads off; another account signed in here reads off.
- **Depends on:** 5.1. **Effort:** high.

### Task 5.3: The moves

- **Files:** `src/accounts/automatic.ts`, `automatic.spec.ts`; `src/services/accounts.ts`, `accounts.spec.ts`.
- **Consumes:** `createSwitcher().ask`, `dropAutomatic`; the setting through `messages/settingWatch.ts`.
- **Produces:** `createAutomatic(deps): { on(value: boolean): void; stop(row, stop): void; cooled(entry: Cooldown):
  void; left(engine): number }`.
- **Red:** off, missing or unreadable: no move · a stop with a destination switches with `by: 'auto'`; with background
  commands or unsent text it shows the choice · a cooldown, made here or heard, moves the other agents on that key one
  after another, each busy one when it goes idle, with `stop: null` and no message; a model's only those on it · a
  computer that slept through the limit hears it as an agent there is next used, and then moves the others · an agent
  with an API key, a guest's, and one picked by hand after the stop stay · a tap, a pick or an agent's ask for that
  agent drops one not yet restarting · B at its limit too is a new stop, and the chain ends with `none` · turned off
  midway: the one that restarts ends, the rest stay · 200 idle agents: one at a time, and `left` counts down.
- **Depends on:** 5.2. **Effort:** xhigh (concurrency).

### Task 5.4: New agents skip an account at its limit

- **Files:** `src/services/accounts.ts`, `accounts.spec.ts`.
- **Red:** on: `newAgents` is the next account and `inUse` has not changed; at the reset it is back; off: `newAgents` is
  `inUse`; all at their limit: `inUse`.
- **Depends on:** 5.3. **Effort:** high.

### Task 5.5: The toggle

- **Files:** `desktop/lib/settings/experimental_features.dart`,
  `desktop/lib/settings/sections/accounts/switch_toggle.dart`, `accounts_section.dart` (its slot, and the progress count
  on an engine's row); `desktop/test/accounts_automatic_test.dart`, the gallery's pictures,
  `desktop/design/desktop-design-system.md`.
- **Red:** off at first, marked Beta, with both lines word for word · a click turns it on for the account and a refused
  write turns it back with the reason · not in Settings ▸ Experimental · a backend without it: no toggle · `3 left to
  move` while agents move.
- **Depends on:** 5.1, 5.3. **Effort:** high.

### Task 5.6: End to end, automatic

- **Files:** `e2e/accountSwitchAutomatic.e2e.ts`.
- **Tests:** two agents on one account, one stops: both go on under B, one after another, one message in all · a fleet:
  the other machine's idle agent moves too · off: neither · a hand pick meanwhile wins · the daemon restarts between the
  two.
- **Depends on:** 5.3, 5.4, part 1. **Effort:** high.

### Task 5.7: Docs (one commit)

- **Files:** `docs/cli.md`, `docs/product-measurement.md` (how to read `auto` beside `tap` and `agent`).
- **Depends on:** 5.3. **Effort:** medium.

---

## Part 6: agents check quota and switch

What an agent needs to decide, act and follow by itself (Ken, issuecomment-7835362364): two new verbs, the same two as
MCP tools, what `ps`, `show`, `wait`, `watch` and `new` gain, and the guide. Its own pull request, after part 2, and
after 3.1 is deployed. It may run beside part 4, but takes 4.8 with it, which 6.13 builds on. The switch is 2.13's: an
agent's ask is one more `by`.

- **In the core: two lines,** the two tools in `HARNESS_AGENT_TOOLS` (6.5), so that Claude Code and Codex run them
  without asking. It gets a core review. Nothing else of part 6 is in a core file or loads in the core's process: what
  `agents_watch` tells a tool (`core/toolWatches.ts`) stays as it is, and no frame gains a label.
- **One request:** every verb asks the service `accounts_list { labels: true, … }`, on the agent's own machine. No new
  request name, so nothing is added to the core's list or the seal.
- **Values:** an agent may move one agent once in 10 minutes, unless that agent is at its limit; an ask is answered
  within 25 s; a wait for a turn's end lasts 30 minutes at most (2.13); `ps` and `show` give the labels 2 s.
- **Today's output stays.** Every field and line below is added beside what is there. One answer changes, as it was
  wrong: an agent that stopped at a limit is no longer `idle` to `wait` or `done` to `watch` (6.12).
- **Labels, never anything else.** What the tools take, print, refuse with and log is a label: `System default`, the
  person's own name for the account, or `Account <n>`. Never an email, an organization, an id, a key or a folder.
- **Lines, exact.** `<name>` is the agent's, `<B>` and `<A>` are labels, `<machine>` is the computer's name.

  | When | Line | Code, exit |
  |---|---|---|
  | The caller itself | `Switches to <B> when this turn ends, in the same conversation. Then you are told to go on.` | 0 |
  | Another agent, working | `<name> switches to <B> when its turn ends, within 30 minutes. To hear how it ended: harness wait <name>` | 0 |
  | Done | `<name> is on <B> now, same conversation.` | 0 |
  | Not over after 25 s | `<name> is still switching to <B>. To hear how it ended: harness wait <name>` | 0 |
  | Already there | `<name> is already on <B>.` | 0 |
  | No such label | `No Claude Code account has that name on <machine>. Run: harness accounts` | `UNKNOWN_ACCOUNT`, 1 |
  | An `@` in `--account` | `Use the account's label, never its email. Run: harness accounts` | `UNKNOWN_ACCOUNT`, 1 |
  | Two with that label | `Two Claude Code accounts have that name on <machine>. Ask the person to rename one: Settings ▸ Agents ▸ Accounts.` | `SAME_LABEL`, 5 |
  | Signed out, gone, or no subscription | `<B> is not signed in with a subscription on <machine>. Ask the person: Settings ▸ Agents ▸ Accounts.` | `SIGNED_OUT`, 5 |
  | At its limit | `<B> is at its limit until 3:45 pm.` | `NO_ROOM`, 5 |
  | Unsent text | `<name> has unsent text. Ask the person to send or clear it.` | `DRAFT`, 5 |
  | Background commands | `2 background commands would stop. End them first.` | `COMMANDS`, 5 |
  | Moved by an agent just now | `An agent switched <name> 4 minutes ago. Wait 6 minutes, or ask the person.` | `TOO_SOON`, 5 |
  | The person's own switch is under way | `<name> is being switched already.` | `ALREADY`, 5 |
  | Open in another pane or terminal | `<name> is open somewhere else. Close it first.` | `TWO_PANES`, 5 |
  | Another engine, an API key, a local or API model | `<name> does not run on an account Harness can switch.` | `NO_ACCOUNTS`, 5 |
  | A guest's harness | `<name> is not yours to switch.` | `NOT_YOURS`, 5 |
  | The caller, outside a pane | `You are not in a Harness pane. Name an agent: harness switch <name> --account <label>` | `NOT_IN_PANE`, 2 |
  | Came back | `<B> did not start. <name> is still on <A>, same conversation.` | `WENT_BACK`, 1 |
  | The lab refused | `Claude Code can't continue this conversation on <B>. Go back: harness switch <name> --account <A>` | `LAB_REFUSED`, 1 |
  | `busy`, `disk`, `other_copy` | `<name> did not switch:` and the pane's line of Global Constraints | the code in capitals, 1 |
  | Older Harness there | `Update Harness on <machine> to switch accounts.` | `UNSUPPORTED`, 1 |
  | To the caller, when its own switch did not happen | `Still on <A>: <B> is at its limit. Go on.` (or `did not start`, `is signed out`, `background commands would stop`) | |

### Task 6.1: The labels, and the list by label

- **Files:** `src/accounts/labels.ts`, `labels.spec.ts`; `src/services/accounts.ts`, `accounts.spec.ts`.
- **Consumes:** `Account.number` (2.1), `AccountStore.list`, `blocked` (2.7), `ownAccount` (2.16).
- **Produces:**

```ts
/** What a tool calls an account: never an email. A name of the person's that has an `@` in it counts as none. */
export function labelOf(account: Account): string            // 'System default' | name | `Account ${number}`
/** Case and outer spaces don't matter. Folders with one key are one account: the first of them that is signed in. */
export function byLabel(accounts: readonly Account[], label: string): Account | 'none' | 'several'
/** A window's last reading. Null: none, or its reset has passed. */
export interface LabelledWindow { usedPercent: number; resetsAt: number | null }
/** The only shape a tool is given. `limited`: at its limit or cooling down, which are one thing here. */
export interface LabelledAccount {
  label: string; state: 'ready' | 'limited' | 'signed_out' | 'no_subscription' | 'missing' | 'unknown'
  fiveHour: LabelledWindow | null; week: LabelledWindow | null; readAt: number | null
  limited: { by: '5h' | 'week'; until: number } | null           // both spent: the later
  limitedModels: { model: string; until: number }[]              // only agents on that model
  /** Names, as `harness ps` has them: 20 at most, and how many more. No guest's. */
  agents: string[]; moreAgents: number
  newAgents: boolean; yours: boolean
}
// accounts_list { labels: true, agentId? } answers { labels: true, engines: [{ engine, accounts: LabelledAccount[] }] }
// accounts_list { labels: true, next: engine, agentId? } answers
//   { labels: true, after: label | null, next: LabelledAccount | null, firstReset: { label, until } | null }
```

- **Code:** the service builds that answer field by field, never by taking fields off the apps' one. `labels: true` in
  the answer tells a client that it is this shape: a CLI from part 2 doesn't know the field and answers the apps' list,
  with emails, which every verb then treats as an older machine's and drops unread. `agentId` is the caller's, for
  `yours`. The list starts no process and reads no usage afresh: the switch itself does that.
- **`next`** is `createSwitcher().next` (2.13), so the order, the rules and the fresh reading are the switch's own. Here
  `agentId` is the agent to move: its account is left out and its model counts. With none, no account is left out. It
  is answered within 25 s, by the last readings when the fresh ones take longer.
- **Red** (`labelOf is not a function`): no name is `Account 3`; `a@example.invalid`, and `Mine (a@example.invalid)`,
  are `Account 3` too; System default keeps its label whatever its account is named elsewhere · an unnamed account on
  two linked machines has one label on both · ` work ` finds `Work`; two, one of them `WORK`, are `several`; a person's
  own `Account 3` beside the unnamed third is `several`; two folders with one key are one · both windows are there, each
  with its own reset; one whose reset is past is `null`, never 0%, and the other stays · a 5-hour stop, a weekly one,
  and a cooldown heard from another machine are `limited` with their `by` and `until`; both spent: the weekly · a
  model's week alone is not `limited`, and is in `limitedModels` · the agents of each account by name, 21 as 20 and 1
  more, a guest's and one on an API key in none · `next` equals what a switch from the same start takes, over the
  candidates of 2.7's and 2.13's tests, and nothing in the store changed; all spent: null, with the first reset · **with
  emails, organizations, plans, folders, ids and keys planted in every account, the answer's text holds none of them**,
  for 32 accounts · a guest: `OWNER_REQUIRED` · another account, on a verified machine share: `OWNER_REQUIRED`, its own
  test.
- **Depends on:** 2.2, 2.7, 2.16. **Effort:** high (security).

### Task 6.2: The switch an agent asks for

- **Files:** `src/accounts/switcher.ts`, `switcher.spec.ts`; `src/services/accounts.ts`, `accounts.spec.ts`.
- **Consumes:** `createSwitcher().check` and `ask` (2.13), `byLabel` (6.1).
- **Produces:** `accounts_switch { agentId, label, by: 'agent' | 'tap', self?: true }` answers `{ state: 'waiting' |
  'moving' | 'done' | 'already', account: label, from?: label }` or `{ error: <code of the table>, account?: label,
  from?: label, resetsAt?, commands?, minutes? }`.
- **Code:**
  - The label is looked up here, on the agent's own machine, so no client needs an id. `by: 'tap'` is a person at a
    terminal; `by` decides the order and the count, and allows nothing.
  - `check` first, so a refusal is the answer, nothing is queued and nothing is counted. Then `ask` with `named: true`
    and `mayEnd: 0`.
  - A working agent, and `self` always: `waiting` at once. Else the answer is held until the switch ends, 25 s at most,
    under the 30 s the core gives a service (`core/serviceLinks.ts`); the verb waits 30 s. The same ask again joins the
    one under way. Nothing here waits longer: `harness wait` is the one long wait, and says how a switch ended (6.12).
  - `self`: after it, the continue message goes once, as after a limit. If it did not happen and the engine was not left
    with unsent text, the table's last line goes instead, once: an agent that ended its turn to be moved is never left
    standing. Either counts as the record's one `said`.
  - Another agent gets the message only when it stood at its limit (`stop`), also when that limit came while it waited.
    Otherwise it moves with no message.
  - **The bound** is memory: agent id to the time an agent's ask last reached `restarting`, dropped after 10 minutes.
    An agent whose account is cooling down is not held by it, and a cooling account is never a destination, so at
    limits a chain ends at the last account. A person's tap or pick is never held.
- **Red**, with 2.13's fake door:
  - already on that account: `already`, nothing queued · idle, with room: `done`, `by: 'agent'`, and the same calls in
    the same order as a tap's; at its limit: one message; not at a limit: none;
  - working: `waiting`, nothing copied; its turn ends: switched; it ends on its limit: switched, and the message sent;
  - `self`: `waiting`, then at the turn's end switched and one message · the destination spent by then: not switched,
    `Still on Personal: Work is at its limit. Go on.` once · unsent text by then: no message at all, the pane's line
    alone · the edge host restarted while it waits: it still switches, one message;
  - each refusal of the table, one test each, with nothing copied, closed, queued or counted;
  - A to B, then B to A by an agent within 10 minutes: `TOO_SOON` with the minutes left; the same by a tap: goes; after
    10 minutes: goes; B at its limit: goes, and not to A while A cools down;
  - two agents that switch each other: one after another, then both `TOO_SOON` · an agent that asks for itself each
    turn: one switch in 10 minutes;
  - a tap, or a pick of an account for that agent, while an agent's ask waits: the tap's account, one switch, and the
    agent's ask is gone · an agent's ask while a tap is under way: `ALREADY` · while an automatic one waits: the
    agent's runs and the automatic one is gone;
  - the same ask twice at once: one switch, both `done` · the fake door never ends: `moving` after 25 s;
  - a guest, and another account on a verified machine share, each `OWNER_REQUIRED`, one test each · a guest's harness
    here, asked by the owner: `NOT_YOURS`;
  - the answers, refusals and log lines hold no email, organization, id, key or folder planted in the accounts.
- **Depends on:** 6.1, 2.13, 2.16. **Effort:** xhigh (concurrency, security).

### Task 6.3: `harness accounts`

- **Files:** `src/agentClient/accounts.ts`, `accounts.spec.ts`; `src/cli.ts` (the dispatch and the full help).
- **Consumes:** `opened`, `machineOf`, `openDaemon`, and the way of `psMachines` (`agentClient/commands.ts`): 5 s a
  machine, 32 at most, one that does not answer listed with why; `ownedMachines` (`cli.ts`), which leaves out a machine
  someone else shares.
- **Produces:** `ACCOUNTS_USAGE`, `accountsCommand(argv, deps): Promise<number>`. The second half of the help is the
  guide (6.6).

```
Usage: harness accounts [--machine <name>] [--json]
       harness accounts --next <claude|codex> [--for <name>] [--machine <name>] [--json]

The Claude Code and Codex accounts on your machines, by the person's own labels: how much of the 5-hour and the weekly
limit is used, when each resets, and which harnesses run on each.
--next: the account an automatic switch would pick now, for the harness --for names, else for you. It moves nothing and
keeps no place. With none that has room it says the first reset, and exits 1.
```

```
Mac Studio (this machine)
  Claude Code
    System default   5h 100% used, resets 3:45 pm · week 61% used, resets Mon 9:00 am · Limited until 3:45 pm
      you, reviewer
    Work             5h 7% used, resets 5:10 pm · week 12% used, resets Thu 8:00 am · new agents
      api-tests
    Account 3        signed out
  Codex
    System default   5h 41% used, resets 6:10 pm · week 30% used, resets Fri 1:00 pm · new agents
MacBook Pro: unreachable. It did not answer in 5 s.
Next: harness switch reviewer --account Work  (it stands at its 5-hour limit)
```

```
Next after System default: Work · 5h 7% used, resets 5:10 pm · week 12% used, resets Thu 8:00 am
No Claude Code account has room on Mac Studio. First reset: Work, 3:45 pm, in 2 h 5 min.
No other Claude Code account on Mac Studio. Ask the person to add one: Settings ▸ Agents ▸ Accounts.
```

- **Code:**
  - `--json`: `{ you, machines: [{ machine, current, state, detail?, engines }], next }`, `engines` as the service
    answers it, with times as ISO. `state` `limited` is said as `Limited until`, a model's as `Opus limited until`. A
    reading over 10 minutes old adds its age, `(40 min ago)`; with none, `usage unknown`.
  - `--next`: one machine, the agent's own, this one when none is named. `--for` names an agent as `harness show` does;
    with none it is the caller, when it runs on that engine there; else no account is left out. `--json`: `{ machine,
    engine, after, next, firstReset: { account, resetsAt, inSeconds } | null }`, `next` null with `code:
    'NONE_HAS_ROOM'`, exit 1.
  - `Next:`, for an agent alone: a harness standing at its limit (6.10) and the account it could go to; when no account
    of its engine has room, `tell the person: every Claude Code account is at its limit, first reset 3:45 pm`.
  - It asks the list of machines of the backend, so signed out, or with the backend away, it lists this computer alone
    and says `Other machines: sign in to Harness to see them.` It works from a plain terminal, where nothing is `you`.
- **Red** (`accountsCommand is not a function`): the text and the JSON of the sketch · an older machine, also one that
  answers without `labels: true` and with emails: `<machine>: update Harness to see its accounts.`, and nothing of its
  answer is printed · `--machine` asks that one alone; a shared machine's name is an unknown machine · signed out of
  Harness: this computer, exit 0 · `--next claude` from a pane on System default: that one is left out; `--for` an agent
  on Opus: an account whose Opus week is spent is not it; from a plain terminal: none left out; `--for` a Codex agent
  with `claude`: the usage, exit 2 · none has room: the first reset and its seconds, exit 1 · `--next` twice: the same
  answer, and no request but the list's.
- **Depends on:** 6.1, 6.10. **Effort:** high.

### Task 6.4: `harness switch`

- **Files:** `src/agentClient/switch.ts`, `switch.spec.ts`; `src/agentClient/commands.ts` (`REFUSED_CODES`, `TOOL_OF`);
  `src/cli.ts`.
- **Consumes:** `target` and `targetAway`, which `harness show` and `close` name an agent by; `opened().caller`;
  `outsideCaller` (`agentClient/model.ts`).
- **Produces:** `SWITCH_USAGE`, `switchCommand(argv, deps): Promise<number>`.

```
Usage: harness switch [<name>] --account <label> [--machine <name>] [--json]

Moves an agent to another of the person's accounts on its machine: same pane, same conversation. With no name, you:
it happens when this turn ends. Labels: harness accounts
Anthropic or OpenAI may see moving at a limit as avoiding it, and lock an account.
```

- **Code:** no name, or the caller's own, is `self`. `by` is `agent` when a caller is found, in a pane or outside, else
  `tap`. An agent on another machine is asked of that machine, and goes to an account there. The line it prints is the
  table's, from the answer's code; `--json` is `{ agent, result, from, account, code?, detail? }`, `result` one of
  `switched`, `already_there`, `went_back`, `refused`, and `waiting` or `switching` when it isn't over: then `next` is
  `harness wait <name>`. Of itself it is always `waiting`: how it ended reaches it as its next message (6.2). An `@` in
  `--account` is refused before anything is sent, and no line repeats what was typed. A tap's rule is this one's already:
  it goes to the account that was named, or nowhere.
- **Red** (`switchCommand is not a function`): each line of the table from its code, with its exit and its `result` · a
  part 2 machine, whatever it answers to a label: `UNSUPPORTED` · no name in a pane: `self` and `by: 'agent'`; the
  caller's own name: the same · no name in a plain terminal, for an agent outside Harness and for a pane whose agent is
  gone: `NOT_IN_PANE`, nothing sent · a name in a plain terminal: `by: 'tap'` · a name on another machine goes there,
  and nothing here · a name two harnesses have: today's `AMBIGUOUS` · `--account b@example.invalid`, also in a JSON
  error: the address is in no output and no request · no `--account`: the usage, exit 2.
- **Depends on:** 6.2. **Effort:** high.

### Task 6.5: The two MCP tools, with no question asked

- **Files:** `src/agentClient/mcp.ts`, `mcp.spec.ts`; **`src/engines/facets/hooks.ts` (a [core
  file](#lines-in-core-files))**, `src/engines/kit/hookSettings.spec.ts`,
  `src/engines/__fixtures__/hook-installers.golden.json` (recorded again, `RECORD_HOOK_GOLDEN=1`);
  `e2e/agentClient.e2e.ts` (its list of tools run without asking).
- **Produces:** in `HARNESS_AGENT_TOOLS`: `accounts: 'harness_accounts', switch: 'harness_switch'`, which gives both
  engines' rules for the verb and the tool; and in `TOOLS`:

| Tool | Description | Takes |
|---|---|---|
| `harness_accounts` | `The person's Claude Code and Codex accounts on each machine, by label: how much of the 5-hour and weekly limits is used, when each resets, and which harnesses run on each. Read it before heavy work, and before you start several harnesses: spread them over accounts with room. next: the account an automatic switch would pick, for the harness in for, else for you; with none that has room, the first reset.` | `next?` (`claude`, `codex`), `for?`, `machine?` |
| `harness_switch` | `Move an agent to another of the person's accounts on its machine, in the same pane and conversation. Use it for an agent at its limit, or for yourself before heavy work your account has no room for; pick an account with room from harness_accounts. It answers how it ended; for an agent still working, harness_wait tells you. Leave name out for yourself: it happens when this turn ends, then you are told to go on. Never switch back and forth. A refusal is final.` | `account`, `name?`, `machine?` |

- **Code:** `harness_accounts` is `readOnlyHint: true`. `harness_switch` is `destructiveHint: false, idempotentHint:
  true, openWorldHint: false`, without which Codex asks or refuses. Both run the verbs, as every tool does.
  `harness_list`, `harness_read` and `harness_wait` run theirs, so 6.11 and 6.12 reach them by themselves; in their
  descriptions, `harness_list` adds `its account`, and `harness_wait` adds `A harness that stopped at a usage limit ends
  the wait, unless it is being switched.` `harness_start` gains `account` (6.13). A deny or ask rule of the person's own
  still wins, and other engines keep their own asking, as for every verb.
- **Red:** the list of tools and their words · `runs` equals `HARNESS_AGENT_TOOLS`, and Codex asks for neither · the
  golden differs by the two verbs and two tools in each engine's rules and in nothing else · a person's own `deny` of
  `harness switch` stays.
- **Depends on:** 6.3, 6.4. **Effort:** high. Core review.

### Task 6.6: The guide

- **Files:** `src/agentClient/help.ts`, `help.spec.ts`; `src/agentClient/mcp.ts` (`INSTRUCTIONS`), `mcp.spec.ts`;
  `plugins/harness/skills/harness/SKILL.md`; `cli/packages/harness-mcp/README.md`,
  `cli/packages/harness-mcp/mcpb/manifest.json`; `website/public/llms.txt`, `website/public/agents/index.html`,
  `website/scripts/agents-site.spec.ts` (`AGENT_VERBS`, `usageSources`).
- **Code:** every copy there is, and no new one. `HARNESS_INSTRUCTIONS` (`lib/agentAttribution.ts`, in every agent's
  system prompt) stays as it is: it is a core file, and it points to `harness --help`, which shows this help first.
  - `harness help agents` has 37 lines and its test allows 40. The three:

```
        harness accounts [--machine <name>] [--json]   the quota of each account: read it before heavy work
        harness switch [<name>] --account <label> [--machine <name>] [--json]
Before heavy work, at a limit, for several agents, or with every account spent: harness accounts --help
```

  - **The guide itself, once:** the end of `harness accounts --help`, which an agent reads when it needs it, so no
    prompt grows. An agent that has only the MCP tools gets the same steps as the `Next:` of 6.3 and 6.12.

```
Before heavy work:    harness accounts. Yours has no room: harness switch --account <label>, then end your turn.
An agent at a limit:  harness wait and harness watch say so. harness accounts --next claude --for <name>, then
                      harness switch <name> --account <label>. Never back and forth.
Several agents:       start each on an account with room, the one with the fewest harnesses first:
                      harness new claude --account <label> --name <name> <project> -- <task>
Every account spent:  harness accounts --next claude says the first reset. Tell the person, or come back then: switch
                      the agent to that account, or, if it is on it already, harness tell <name> -- go on
```

  - `INSTRUCTIONS` are 1,962 characters as served, and grow no longer: the end is what a client would cut. Three edits,
    1,960 after them. `Then list (harness_list), … (harness_machines).` becomes `Then list (harness_list), search what
    was already said (harness_search) and see machines (harness_machines). Before heavy work, read the quota
    (harness_accounts); harness_switch moves one at its limit.` `(a review, a second opinion from Codex)` goes, and
    so does `: those are the person's`.
  - `SKILL.md`: the two verbs in its block; `accounts`, `switch` and the two tools in its lists of what runs without
    asking and of the MCP tools; and a section `Accounts and limits` with the guide's four lines, word for word.
- **Red:** the help names both verbs and is 40 lines at most · `harness accounts --help` has the four, each command in
  it with options its verb takes, and `SKILL.md` has the same four · `INSTRUCTIONS` name both tools in their first 1,400
  characters and are 1,962 at most · `agents-site.spec.ts` and `listings.spec.ts`: each page and the skill teach both
  verbs, with options they take, and the manifest lists the served tools in order · no copy says `email`.
- **Depends on:** 6.5, 6.12, 6.13. **Effort:** medium.

### Task 6.7: End to end, two agents and two accounts

- **Files:** `e2e/accountTools.e2e.ts`; `e2e/sharedMachines.e2e.ts` (its list of what a guest is refused).
- **Tests**, with the fake engines, each verb run in a pane as an agent runs it:
  - `harness accounts` from a pane, from a plain terminal and by `harness mcp`: the same accounts, `you` in the pane
    alone;
  - an agent moves another at its limit: the same pane, agent id and session id on B, one continue message, the line in
    the pane;
  - an agent moves itself: its turn ends whole, then B, then one message, for Claude Code and for Codex; straight back:
    `TOO_SOON`;
  - the person taps another account meanwhile: theirs;
  - unsent text typed between the ask and the turn's end: nothing closed, nothing lost;
  - **the workflow, by one agent with these tools alone:** it starts two harnesses with `--account`, one on each
    account; `ps` and `accounts` name both; the first hits its limit under `harness wait`, which ends with exit 3 and
    the reset; `--next` names the account; `switch` answers `switched`; `wait` then ends 0 with the answer. The last
    account spent too: `--next` exits 1 with the first reset;
  - the same limit with the automatic setting on (in the later of parts 5 and 6): `wait` does not end at the limit, and
    `watch` prints `limit`, `switched` by `auto`, then `working`;
  - the edge host killed while `watch` runs, and a switch meanwhile: each event once;
  - `startFleet`: an agent here moves one there, to an account there, and `wait --machine` hears its limit and its
    switch; a machine that is off is a line, and exit 0; an account with no name has the same label in both machines'
    lists, and that label moves an agent there to that account;
  - a guest's window asks `accounts_list` and `accounts_switch`: `OWNER_REQUIRED` each, and `harness accounts` on the
    guest's own computer does not list the shared machine;
  - another account's computer, with nothing shared: it does not reach this machine, and its `harness accounts` and
    `harness switch --machine` don't know it;
  - with made-up emails and organizations at `example.invalid` in every fake login: **every stdout, stderr, JSON, MCP
    answer and daemon log of the run holds none of them, and no account id, key or folder.**
- **Depends on:** 6.5, 6.11, 6.12, 6.13, 2.18, part 1. **Effort:** high.

### Task 6.8: End to end on Windows

- **Files:** `e2e/accountSwitchWindows.e2e.ts`; `src/commandHost.spec.ts`.
- **Tests:** through `harness.exe`, in a pane and in a plain console: `accounts`, `switch` of another agent and of
  itself, a label with a space; `wait` that ends at a limit, where the service runs in the core's process; no console
  window shows · in `commandHost.spec.ts`: both verbs start only the installed host, as `harness send` does there.
- **Depends on:** 6.7, 2.21. **Effort:** high.

### Task 6.9: Docs (one commit)

- **Files:** `docs/cli.md` (both verbs under "Automation": what they print, the refusals, the 10 and 30 minutes, that
  nothing asks first, and that the labs may treat moving at a limit as avoiding it; the fields, events and exit codes
  that `ps`, `show`, `wait`, `watch` and `new` gain, under each), `cli/AGENTS.md` (what stops a round of switches),
  `docs/product-measurement.md` (how to read `agent` beside `tap` and `auto`).
- **Depends on:** 6.6. **Effort:** medium.

### Task 6.10: What each agent runs on, and what happened to it

- **Files:** `src/accounts/events.ts`, `events.spec.ts`; `src/accounts/watch.ts`, `store.ts` and their specs;
  `src/services/accounts.ts`, `accounts.spec.ts`.
- **Consumes:** `labelOf` (6.1), `stopIn` (2.5), `createSwitcher().state` (2.13), `nextAccount` (2.7).
- **Produces:**

```ts
/** `other`: credits, spend, team or an API key's: a limit no switch answers. */
export interface LabelledLimit { window: '5h' | 'week' | 'model' | 'other'; model?: string; resetsAt: number | null }
/** `account` null: on none (an API key, a local or API model, another engine). */
export interface LabelledAgent {
  id: string; account: string | null
  /** Its last turn ended on this limit, on the account it is on, and no turn began since. `next`: an account with room
   *  by the last readings. Also after the reset: it has still not gone on. */
  limit?: LabelledLimit & { next: string | null }
  /** A switch on its way, of any `by`, until its message is taken. */
  switching?: { to: string; by: SwitchBy }
  /** How its last switch ended, until its next turn begins. */
  lastSwitch?: AccountEvent
}
export interface AccountEvent {
  seq: number; agentId: string; at: number; kind: 'limit' | 'switched' | 'not_switched'
  account: string; limit?: LabelledLimit; from?: string; to?: string; by?: SwitchBy; why?: SwitchWhy
}
// accounts_list { labels: true, agents: 'all' | string[], after?: seq } answers
//   { labels: true, cursor: seq, agents: LabelledAgent[], events: AccountEvent[] }
```

- **Code:**
  - **Pushed, by an ask that is held.** Without `after` it answers at once. With it, it answers as soon as an event of
    those agents comes after `after`, or after 25 s with none, and the client asks again with the new `cursor`. The
    event is there the moment it happens; what repeats every 25 s is one small request, because the core gives a
    service no longer. It works the same for another machine, to which `agents_watch` pushes nothing. 64 are held at
    once; one more is answered at once, with `held: false`, and its client looks again as it does today. A connection
    that closes ends its own (`closed`).
  - **An event is saved** in `accounts-state.json`, in the same write that keeps the stop or ends the switch, with the
    accounts' ids; the labels are put in as it is answered. 64 at most, none over a day. `seq` is saved too, so a
    restarted host goes on from it. An `after` higher than it has (the file was lost) is answered with all there is.
  - **`limit` is not the choice** (2.23), which a `Wait`, a `Not now` or the reset clears. `watch.ts` keeps each row's last
    `FoundStop` with the account it was on. For agents named by id, it first reads what their transcripts have gained:
    an agent seen idle a moment after its turn is never answered without its limit.
  - A stop and what follows it are one step: the answer that first shows a `limit` already has `switching`, when the
    automatic setting moves that agent.
  - `all` is for `ps`: from memory alone, no file, process or reading. A guest's harness is in neither.
- **Red** (`createEvents is not a function`): a stop: one `limit`, with its window and reset; the same stop read again,
  after a restart too, none; one over a day old, none · a switch that ended `done`: one `switched` with both labels and
  its `by`, each of the three; `went_back`, `refused` and `server_refused`: one `not_switched` with its `why` · held:
  answered at the event, not before; two asks, both; 25 s: no events and the same cursor; the connection closed: no
  promise and no timer left · an ask with the last cursor after the host restarted: what came in between, once · the
  65th event drops the first · a credits stop and an API key's: `other`, `next` null · the person's message, or a turn
  that begins: `limit` is gone; the reset passing: it stays · switched with a message: `switching` until the message is
  taken · a transcript that grew since the last read, asked by id: read first · 200 agents as `all`: under 20 KB, and no
  file opened · a guest, and another account on a verified machine share, each `OWNER_REQUIRED`, one test each · with
  emails, organizations, ids, keys and folders planted: none in any answer or log line.
- **Depends on:** 6.1, 2.6, 2.13, 2.23. **Effort:** xhigh (concurrency, security).

### Task 6.11: `ps` and `show` say the account

- **Files:** `src/agentClient/agentAccounts.ts`, `agentAccounts.spec.ts`; `src/agentClient/commands.ts` (`psCommand`,
  `psMachines`, `showCommand`, `formatRows`), `model.ts` (`Row`), `commands.spec.ts`.
- **Produces:** `agentAccounts(daemon: Pick<Daemon, 'request'>, agents: 'all' | string[]): Promise<Map<string,
  LabelledAgent> | null>`: null after 2 s, on any error, and for an answer without `labels: true`. In `--json`, on each
  harness of `ps` and on `show`:

| Field | When |
|---|---|
| `account: "Work"` | It runs on that account. `null`: on none. Left out: not known (an older machine, the service slow or down) |
| `limit: { window, model?, resetsAt, next }` | It stands at a limit |
| `switching: { to, by }` | A switch is on its way |

- **Code:** `agent` is the engine already (`Claude Code`), so there is no second field for it. Text: `ps` has a column
  `ACCOUNT` after `ACTIVE`, only when a row of it runs on another account than System default, so a person with one
  account sees today's table; `show` has `account: Work` under its first line, and `limit: 5-hour limit, resets 3:45
  pm`.
- **Cost:** one request more for each machine asked, on the line that is open, beside the ones for what each harness is
  about: 32 more with `ps --machines` on 32 machines. Nothing waits for it past 2 s, inside the 5 s a machine has.
- **Red** (`agentAccounts is not a function`): the fields and the column; a machine with System default alone: today's
  text, byte for byte · the service never answers: `ps` ends within 2 s more than the rest, exit 0, no `account` field ·
  `UNSUPPORTED`, `SERVICE_UNAVAILABLE`, and a part 2 answer with emails: the same, and no email printed · `ps
  --machines` over 32 fakes: one such request each · a harness on a local model: `null` · the tools `harness_list` and
  `harness_read` print the same.
- **Depends on:** 6.10. **Effort:** high.

### Task 6.12: `wait` and `watch` say a limit and a switch

- **Files:** `src/agentClient/accountEvents.ts`, `accountEvents.spec.ts`; `src/agentClient/commands.ts` (`waitCommand`,
  `follower`, `watchCommand`, `watchMine`, `printWatch`), `readUsage.ts`, `commands.spec.ts`.
- **Produces:** `followAccounts(daemon, agentIds, heard): { now(id): LabelledAgent | null; fresh(id): Promise<…>;
  close(): void }`, one held ask a machine's line, which wakes the verb's sleep as a push does (`pushedBy`).

**`watch`: three events beside today's**, each once, with the time it happened:

| `event` | Text | `--json`, beside `at`, `name`, `id`, `agent`, `state` |
|---|---|---|
| `limit` | `14:02:11Z bob: limit: 5-hour limit on Personal, resets 3:45 pm` | `account`, `limit: { window, model?, resetsAt, next }` |
| `switched` | `14:02:40Z bob: switched: Personal to Work, by an agent` (`by a tap`, `automatically`) | `from`, `to`, `by: tap, agent, auto` |
| `not_switched` | `14:02:40Z bob: not switched: Work did not start, still on Personal` | `from`, `to`, `by`, `why` |

**`wait`: how a harness that stopped at a limit ends it:**

| It stands | `wait` |
|---|---|
| At a limit, no switch on its way | Ends for it: `state: "needs-input"`, `limit`, exit **3**. Text: `bob: needs the person · at its 5-hour limit on Personal, resets 3:45 pm`, and `Next: harness switch bob --account Work`; with no account to go to, `Next: tell the person: every Claude Code account is at its limit, first reset 3:45 pm` |
| At a limit whose reset has passed | The same, with `its 5-hour limit on Personal has reset, and it has not gone on` |
| A switch on its way, by anyone | Goes on, whatever its screen shows, until the switch has ended and its message is taken |
| Switched | Goes on to the end of the turn the message starts. A silent move of an idle harness: idle, exit 0 |
| Not switched | At its limit: as the first line. Else as any harness: working, or idle and exit 0 |

- **Code:**
  - Each harness in `wait --json` also has `account`, and `accountEvents`, those that came while it waited. In text each
    is a line under the harness's own, in `watch`'s words. A switch that ended just before is `lastSwitch`, not an
    event.
  - Exit 3 and `needs-input` are what Claude Code's limit menu gives today. Codex draws no menu, so a limit read as
    `idle`, exit 0, and `done`: that answer was wrong, and it is the one thing that changes. In `watch`, `needs_person`
    follows `limit`, so a program that knows only today's events still hears that it stopped; with a switch on its way
    it doesn't, and `working` comes after `switched`.
  - Before either says idle or done, it asks that harness's standing afresh (`fresh`), with 2 s: no answer, and it says
    what it says today.
  - It can't hang: a wait for a switch is bounded by the switch's own 30 minutes, and by `--timeout`, 30 minutes when
    left out. The MCP tool's time is its own, as today.
  - The service away, or an older machine: today's `wait` and `watch`, with nothing said of it. It asks again at each of
    its looks, from the last cursor.
- **Red** (`followAccounts is not a function`), each for a harness here and for one on another machine:
  - Codex stops at its 5-hour limit: `wait` exits 3 with the window and reset, never 0, though its screen is idle twice;
    Claude Code with its menu: 3, once; a credits limit: 3, `other`, no account to go to · `--any` with another still
    working: ends;
  - it stood at the limit before `wait` or `watch` began: the same end; `watch` says `limit` first;
  - a limit and at once an automatic switch: `wait` goes on and ends with the new turn's answer, exit 0, with both
    events; `watch`: `limit`, `switched`, `working`, `done`, no `needs_person`;
  - the same, and it went back: `not_switched`, then 3;
  - between the switch and its message the harness is idle on the old turn: no end, no `done`;
  - a switch that waits for a long turn: `wait` hears its end; the switch's 30 minutes pass: `not_switched`, `busy`, and
    `wait` goes on with the turn;
  - the edge host restarts, and the line to the other machine drops, with an event meanwhile: said once; nothing said
    twice over 10 held asks;
  - an older machine, and the service down: output and exit of today's specs, byte for byte, and every spec of `wait`
    and `watch` there is passes with no line of it changed;
  - a wait of 30 quiet minutes on the fake clock: at most 75 such asks a machine, and no list more than today.
- **Depends on:** 6.10. **Effort:** xhigh (concurrency).

### Task 6.13: `harness new --account <label>`

What "spread agents across accounts" needs: without it every new harness starts on the account in use, and one that was
just started can't be moved, as it is at work on its first turn.

- **Files:** `src/lib/newCommand.ts`, `newCommand.spec.ts`; `src/agentClient/accountInUse.ts`, `accountInUse.spec.ts`;
  `src/services/accounts.ts`, `accounts.spec.ts`; `src/agentClient/mcp.ts` (`harness_start` takes `account`),
  `mcp.spec.ts`.
- **Produces:** `--account <label>`; `accountInUse(daemon, engine, label?)`; `accounts_list { labels: true, engine,
  start: label }` answers `{ labels: true, claudeHome? , codexHome? }` (neither: System default) or `UNKNOWN_ACCOUNT`,
  `SAME_LABEL`, `SIGNED_OUT`, `NO_ROOM`.
- **Code:** the folder goes from the machine's service into that machine's own `agent_create`, as the account in use
  does (4.8), and is in no output. A label the person asked for is never replaced by another account: refused, in the
  table's words, and nothing starts. It opens no more starts than today: the same limits and settings.
- **Red:** the create carries the account's folder; System default's carries none, also with another account in use ·
  each refusal, with no create sent and no folder in the line · an `@` in it: refused unsent, not repeated · with
  `--machine`, the label is that machine's · an engine with no accounts: `NO_ACCOUNTS` · an older machine: `UNSUPPORTED`
  and nothing starts, never on another account · with a profile flag beside it: the usage, exit 2.
- **Depends on:** 4.8, 6.1. **Effort:** high.

---

## What can run at once

| Part | Start together | Longest chain |
|---|---|---|
| 2 | 2.1 (minutes), 2.17, 2.18, 2.24, 2.26; then 2.30, and 2.2 after it, 2.3, 2.5, 2.7, 2.8, 2.10, 2.12; then 2.4, 2.6, 2.9, 2.11, 2.14, 2.23, 2.25; then 2.15, 2.27 | 2.1 → 2.10 → 2.11 → 2.13 → 2.16 → 2.19 (six; through 2.30 and 2.2, through 2.8 and 2.9, and through 2.15 to 2.28, as long) |
| 3 | 3.1, 3.3 | 3.1 → 3.2 → 3.4 → 3.8 → 3.5 → 3.6 |
| 4 | 4.1, 4.8, 4.9, 4.14 | 4.1 → 4.5 → 4.7 → 4.18 → 4.12 (five; 4.14 → 4.15 → 4.16 → 4.4 → 4.12 as long) |
| 5 | 5.1 | 5.1 → 5.2 → 5.3 → 5.4 → 5.6 |
| 6 | 6.1, 4.8 (beside part 4); then 6.2, 6.10 and 6.13, one after another in the service's file; then 6.3, 6.4, 6.11, 6.12 | 6.1 → 6.2 → 6.4 → 6.5 → 6.7 → 6.8 (six; 6.1 → 6.10 → 6.3 → 6.5 → 6.6 → 6.9 as long) |

`src/services/accounts.ts` is one task's at a time (2.16, 3.2, 3.4, 3.8, 3.5, 5.3, 5.4, 6.1, 6.2, 6.10, 6.13), which
their dependencies order within a part, and part 6's in this order; parts 5 and 6 are not built at once.
`agentClient/commands.ts` is 6.4's, then 6.11's, then 6.12's. `switcher.ts` is 2.13's, then 6.2's. `app_state.dart` is
4.1's, then 4.7's; `accounts_controller.dart` is 4.1's, then 4.4's, then 4.18's; `swarm_search.dart` is 4.5's, 4.7's,
then 4.18's. `engineSignIn.ts` is 2.26's, then 2.25's, then 2.27's, `src/services/devices.ts` is 3.4's, 3.8's, then
3.5's, and `store.ts` is 2.2's, then 2.25's. `stateWrites.guard.spec.ts` gains a line in 2.2 and in 2.10, and
`transcriptOpen.guard.spec.ts` in 2.6 and in 2.24, merged by hand.

## Verification

Fakes only: `fakeEngine.mjs`, throwaway homes, `IsolatedDaemon`, `startFleet`'s local backend, `FakeDial`. No real
account, login folder or production.

| Check | Where | What a person would see |
|---|---|---|
| 2.19, 2.20, 2.28, 3.6, 5.6, 6.7 | Linux: PR CI's `linux-e2e` runs the pull request's own e2e files. macOS: the same files on the Mac Studio | Green, and the log lines of one switch with no name in them |
| 2.21, 6.8 | Windows: `vitest.e2e.windows.config.ts` with `E2E_BUNDLE=1`, in the Windows VM | A switch with the old engine still holding its file; an account signed in with no console window |
| Signing in with npm's shims on Windows (2.25, 2.27) | PR CI's Windows job, which runs `engineSignIn.windows.real.spec.ts` | Green |
| The weekly guard (2.29) | Once by hand on its branch: **Actions → Codex hook trust → Run workflow**; before that on a Mac, `bash cli/e2e/signInPins/run.sh podman <checkout> <out> <Claude Code version> <Codex version>` | Four pages in the summary, all `passes` |
| The whole CLI e2e, once for part 2 and once for part 3 | GitHub, workflow **CLI end to end** on the branch | Green. One run, as validation-and-release.md has it |
| The edge host's footprint | `FOOTPRINT=1 E2E_BUNDLE=1` with `e2e/footprint.e2e.ts`, on the part's base and its head, on the Mac Studio and on Linux | `harnessd-edge` and the total at idle, memory and CPU, before and after, in the pull request |
| A 100 MB transcript, made up | macOS, Linux, Windows: the copy, timed from its log line; the edge host's peak from 2.20 | Under 2 s, and at most 64 MiB more, in the pull request |
| Parts 4 and 5 on a real window | A tester on a Mac with a window server and in the Windows VM, the app against an isolated daemon with fake engines | Screens in light and dark, the strip, the choice, the toggle; the sign-in panel's steps, with the browser in front and the app hidden |
| The native status bar (4.5 edits `desktop/macos/`) | macOS: `desktop/tool/check_native_window.sh` | Green |
| The Pro's row | A real Pro dial against a fake agent, with a person there | Two choices, Send switches; an older firmware shows the line |

### A person's check

**Passed on 2026-12-18, by the PO with two real Claude accounts, in throwaway homes:** a conversation started on the
first account, copied to the second and resumed by its id with the variable, goes on; without it, the account screen
shows. Not checked: that the second's usage moves, and Codex (spec, Decisions).

**Before part 4's pull request leaves draft, once, by the same person,** as the fakes can't show what the labs' pages
do: at one computer, they add their second Claude Code account on the other, by `Sign in`. The row there shows that
account and its usage, and nobody touched that computer. Then, with their one ChatGPT account, `Add account` for Codex
with port 1455 held on the first computer: the one-time code signs it in, and the row says `Same account as …`. ChatGPT
may ask them to allow one-time codes first. They then remove that one, and their own Codex still answers. Nobody writes
down an email, a code or a page.

**Before part 6's pull request leaves draft, once,** with the two Claude accounts of the first check: in a Claude Code
pane and in a Codex pane, they ask the agent how much quota is left. Each runs `harness accounts` with no question
asked, and answers in labels. Then they ask the Claude one to switch itself to the other account: its turn ends, the
pane says so, and it goes on. Last, they ask it to start two harnesses, one on each account, and to wait for both.

### Local gates

`python3 scripts/local-checks.py --list <paths>`, run for this plan:

| Part | Gates |
|---|---|
| 2 | `npm run test:core` (macOS) and `npm run test:harnessd` |
| 3 | `npm run test:core` |
| 2.29 | None: PR CI runs its tests. It changes a workflow, so it is merged by hand after its two security reviews |
| 4 | `make desktop-test` and `bash desktop/tool/check_native_window.sh` (macOS), both for 4.5's line in `desktop/macos/`; the Dart paths and 4.8's CLI files alone list none |
| 5 | `npm run test:core` |
| 6 | `npm run test:core` (macOS), for the switcher's, the tools' and `hooks.ts`'s paths |

From [what PR CI does not run](../validation-and-release.md#what-pr-ci-does-not-run): the full CLI e2e and the native
window check, both above. Codex's hook trust: no hook changes, and 2.29 runs its workflow once for the pages. Run the
list again on each final diff.

## Not verified

- The name of a model's weekly window in Claude Code's limit line: 2.5 settles it, and says what a type it doesn't know
  does.
- A real sign-in, either way, and a real page's way back to another computer's `localhost`: the person's check above.
  Any of it with the real CLIs on Windows or Linux.
- That a ChatGPT account takes a one-time code without being set to: its page says so if not.
- What `codex logout` does with no network: 2.15 takes the folder's identity for the answer, whatever it exits with. Nor
  that the sign-in it takes back at the lab is that folder's alone, when two folders have one account: the same check.
- That Codex keeps `--experimental_issuer`, which is not in its help: the weekly guard goes red if it goes.
- The Desktop under WSL with the browser on Windows: whether Windows sends `localhost` to the Desktop's port there.
- Part 1's field and feature names, and N10.
- How much of an MCP server's instructions each client shows its agent: 6.6 keeps ours at the length they have.
- That an agent told to check its quota does so: part 6's counts, two weeks after its release, say.

## Every case and design line

| Case (spec) | Test |
|---|---|
| A limit before the person's last pick for that agent | 2.7, 2.23 |
| A hand switch or pick while an automatic one waits | 2.13, 5.3, 5.6 |
| API key, token or unknown identity | 2.3, 2.7, 3.4 |
| A key, a token, another address or another service in the account folder | 2.3, 2.7, 2.19, 2.23 |
| Signed out, cooling down, or the same account in two folders | 2.7 |
| Room against no reading | 2.7 |
| A spent reading, old, its reset ahead | 2.4, 2.7 |
| The destination reached its limit since the choice was shown | 2.13, 2.19 |
| The 5-hour and the weekly limit, each with its reset; both spent | 2.4, 2.5, 2.7 |
| A model's weekly limit | 2.5, 2.7, 5.3 |
| Every account at its limit | 2.7, 2.23, 3.3, 4.6 |
| The limit quoted in an answer, or in old scrollback | 2.5 |
| No reset time | 2.7 |
| Two agents on one account stop together | 2.23, 5.3, 5.6 |
| Unsent text in the box | 2.13, 2.19 |
| Background commands running | 2.23, 2.13, 2.19, 4.6, 5.3 |
| A message of the person's already on its way | 2.13, 2.19 |
| The engine's limit menu open | 2.12, 2.13, 2.19 |
| A turn that starts between the copy and the stop | 2.13, 2.19 (the refusal is part 1's) |
| A message sent during the restart | Part 1; seen in 2.19 |
| The core stops between the old engine's stop and the new one's publication | Part 1; the service's side 2.13, 2.20 |
| Neither home brings the engine back | Part 1; the row's line 2.13 |
| A resume inside the engine after the copy | 2.13, 2.19 (the refusal is part 1's) |
| Discovery finds the old copy by its id | Part 1 |
| A tool sends a folder that is not a listed account, at a create or a restart | Part 1; at a restart seen in 2.20 |
| A restart into a home sent to an older core | 2.12, 2.16 |
| The dial's open card | 3.4, 3.6 |
| The choice tapped twice, or on two devices | 2.13, 3.4, 4.10 |
| The resume fails | 2.13, 2.19 (the start on the old account is part 1's) |
| The destination has another copy | 2.8, 2.19 |
| A switch back to the first account | 2.8, 2.19 |
| A forked Codex thread | 2.9, 2.19 |
| Codex refuses the owner at the launch | 2.13, 2.19 |
| The server refuses Codex's history at the first turn | 2.13, 2.19, 4.6 |
| Claude Code's account screen, with a lab that asks | Part 1 sets the variable; 2.13, 2.19 |
| A custom agent, skill and MCP server in System default | 2.10, 2.11, 2.19 (Harness's connections are part 1's, N10) |
| The daemon restarts at each step | 2.13, 2.20 (the edge host alone too) |
| One conversation open in two panes | 2.13 |
| Outside a Harness pane | 3.5 |
| Subagents and teams | 2.19 |
| A pane's agent picked another account by hand, idle or working | 2.13, 2.19, 4.18 |
| The account picked by name is signed out or at its limit | 2.13, 4.18, 6.2 |
| The person's pick while an agent's ask waits | 2.13, 6.2, 6.7 |
| An agent switches itself | 6.2, 6.7 |
| Its own switch does not happen | 6.2 |
| An agent asks for a working one | 2.13, 6.2 |
| A to B to A by agents; two agents that switch each other | 6.2, 6.7 |
| Two accounts with one label; a label that is an email | 6.1, 6.2, 6.4 |
| A guest, another account, a guest's harness | 2.16, 6.1, 6.2, 6.7 |
| A caller outside a pane | 6.3, 6.4, 6.7 |
| An agent on another machine; a machine that does not answer | 6.3, 6.4, 6.7 |
| A harness waited on stops at a limit; it stood there before | 6.10, 6.12, 6.7 |
| A limit, then at once an automatic switch; one that went back | 6.10, 6.12, 6.7 |
| An event while the host or a line was down | 6.10, 6.12, 6.7 |
| `ps` and `show` with the accounts service slow, down or older | 6.11 |
| A machine whose CLI answers a tool with emails | 6.1, 6.3, 6.11 |
| The next account; none has room | 2.13, 6.1, 6.3 |
| New harnesses on different accounts | 6.13, 6.7 |
| Named or dragged with the other computer off, or its service down | 2.14, 2.16, 2.20 |
| Named on two computers at once; clocks that differ | 2.30 |
| An order from a computer that lacks some of the accounts | 2.30, 2.20 |
| One account with no name on two computers | 2.30, 6.1, 6.7 |
| Removed on one computer, still on another; added again | 2.2, 2.20 |
| A limit that ended early | 2.2, 2.14, 2.23 |
| A limit on a computer with no dial, a dial on another | 3.8, 3.6 |
| Picked on the dials of two computers | 3.8, 3.6 |
| One account read on two computers at different times | 4.1, 4.3, 4.5, 4.11, 4.18 |

| Design line | Where |
|---|---|
| 1. Growth: account, cooldown, switch, handled stop | 2.2 |
| 1. Growth: an account's name, place and number, kept by key | 2.30, 2.2 |
| 1. Growth: the time an agent's ask last moved an agent; an event | 6.2; 6.10 |
| 1. Growth: choice; copied session; record of the setup | 2.23; 2.8, 2.24; 2.10 |
| 2. One writer, one queue, a pick jumps it, the later `until` wins | 2.2 (and 2.24, 2.10), 2.13, 2.14; the per-agent lock and one engine at a time are part 1's |
| 3. 32 accounts and 20 KB; 256 KB of one transcript; 60 s; no polling; a reading that starts no process | 2.15, 2.16; 2.6; 2.3; 2.6, 2.16; 2.4 |
| 3. One more request a machine for `ps`; 64 held asks of 25 s | 6.11; 6.10, 6.12 |
| 4. Scale: one small request a machine; one after another with a count; size and time of the copy, and what it costs the edge host | 2.14; 5.3, 5.5; 2.8, 2.20 |
| 5. Older CLI; older apps; older machine; older core; the seal | 4.1, 4.9, and never an account to one that would ignore it 2.25; 2.16; 2.14; 2.12; 2.17. Readers of a home: part 1 |
| 6. Backend first; the profile files unchanged; the setting off when missing | 3.1, 5.1; 2.2; 5.1 |
| 7. The account's own only; a shared line without names; logs and counts of kinds; labels alone for tools | 2.16, 2.25; 4.2, 4.6; 2.3, 2.8, 2.28, 3.2, 4.14, 4.15; 6.1, 6.2, 6.4, 6.7 |
| 8. Each folder's own login; a guest refused; a missing login stops | 2.15, 2.25; 2.6, 2.16, 2.25; 2.13 |
| 9. A line for each failure; the service down; a stopped agent | 2.13, 4.2; 2.16, 3.4; 2.13 |
| 10. macOS, Linux, Windows, where it runs in the core's process; phone and dials; WSL folders not offered | 2.19, 2.28, 2.16, 2.21, 2.25, 2.27; 4.10, 3.6; 2.15 |
| On the person's other computers: name, order, number, limit; percent; dials | 2.30, 2.2, 2.14, 2.16; 4.1; 3.8, 3.6 |
| The pieces: a service in the edge host | 2.16, 2.20 |
| The account new agents use | 2.2, 4.7, 4.8, 4.9, 5.4 |
| The accounts screen; the status bar; ⌘K ▸ Models | 4.3, 4.4, 4.11; 4.5; 4.18 |
| Agents run their accounts: the tools; who asks first; the guide | 6.3, 6.4, 6.5, 6.11, 6.12, 6.13; 6.2; 6.6 |
| Signing in: the folder; the login in it; the catcher and what it sends; the panel | 2.15; 2.25, 2.28; 4.14, 4.15; 4.16, 4.4, 4.12 |
| Signing in, not caught: a pasted code; a one-time code and its page's guard | 2.28, 4.15; 2.27, 2.29, 4.15 |
| Signing in: one at a time, 15 minutes, `Cancel`; first-run screens; a Codex account signed out first; an account there already | 2.26, 4.15; 2.25; 4.4; 2.16, 4.3 |
| Measures | 3.1, 3.2 |
| The core's part, the row field, saved data keyed by home | Part 1 |
