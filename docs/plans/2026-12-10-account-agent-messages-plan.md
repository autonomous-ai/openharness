# Agent Messages across the whole account: implementation plan

> **For agentic workers:** execute with docs/joining.md phase 3 (a queue of tasks, each test-first: the red test
> committed, then the code). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** behind the one Agent Messages switch, `harness send` and `harness show` reach every harness of the account
that is in a tab, on every one of its computers; `harness keys` goes from a harness that leads a tab into any harness of
the account that leads none; every harness has one name, `Name-xxxx`; the switch is back in Settings.

**Architecture:** all of it is Agent Messages (`cli/src/messages/`, the edge host's process). The directory it already
reads (`GET /api/agent-messages`) gains an account view (`directory.ts`: own tabs, own harnesses, who leads). Names come
from one pure module (`accountNames.ts`). The receiving computer judges every request from its own fresh directory and
the relay's record of the asking computer (`Asker.machine`, which the core already hands every service). An entry is
logged under each end's tabs (`logTabs.ts`, `store.ts`), marked `to`/`from <tab>`. `show` asks the service to resolve a
name (a new local-only `agent_messages` action) and then reads that computer as `--machine` does. Desktop gets the
switch back and a cross-tab mark in Show Agent Messages. No file in `cli/src/core/` changes.

**Tech stack:** TypeScript (CLI, Agent Messages, the measure vocabulary), Flutter (Settings, Show Agent Messages),
vitest, flutter_test, the CLI e2e fleet (`cli/e2e/harness/fleet.ts`).

**Spec:** [2026-12-10-account-agent-messages-design.md](2026-12-10-account-agent-messages-design.md), GitHub issue #5104.
Prior art: the keys plan [2026-12-08-leader-sends-keys-plan.md](2026-12-08-leader-sends-keys-plan.md) (#4886), whose
code this changes.

## Global Constraints

- One switch: with Agent Messages on in Settings, everything below is on; no per-harness opt-out. Off by default.
- `send` and `show`: every harness of the account reaches every other, on every computer and in every tab. A harness in
  no tab is not listed.
- `keys`: a harness that leads any tab may press keys in any harness of the account that leads no tab. A leader never
  presses keys in another leader. Never `C-c`, and only on the account's own computers. The target computer's daemon
  enforces the rule, from its own fresh directory read.
- Leads = is the `leader` of one of the account's own tabs, listed there as its own pane. Another account's roster never
  makes a leader. A tab with no leader set has no leader. The PM leads its own tab: no PM-specific code or role.
- The sending computer is always the relay's record (`Asker.machine`), never the request's `from.machineId`: on every
  receiving path, `deliver`, the file's chunks, `press`, and also `tell` from another computer, `started` and `handed`
  (the leader, same cause). A relayed request whose asker carries no machine is refused the same way.
- Keys: `Enter`, `Esc`, `Up`, `Down`, `Left`, `Right`, `Tab`, `0`-`9`; 16 keys per command, one digit, 60 keys a
  minute per sender. A command is checked whole before its first key.
- Names: `<name>-<id4>` (first 4 characters of the agent id); when two share a name and the first 4, both get more, up
  to the shortest length that tells them apart. Another account's harness: `<account>/<name>-<id4>`. Matching, in
  order: the full name (case-insensitive), a bare name only one harness has, then today's prefix, "…" and id-prefix
  matches. More than one match: `"x" could be A-1a2b or A-9f3c.`, naming at most 6. The same name in `send`, `show`,
  `keys`, the note, `harness send`'s list, the sender line, the log and every error. `harness ps`, the pane header and
  the task markers (`assignee:`) keep their own names. Desktop keeps the app's own harness names in Show Agent Messages
  and the pane marks (`⌨ <name>` included): `Name-xxxx` is for agents, and Desktop's frames carry no new name field
  (the leader).
- Shared tabs (another account): unchanged. `send` with another account's harness only inside the shared tab both are
  in; `show` and `keys` never leave the account.
- The log: an entry under each end's tabs, marked `to <tab>` / `from <tab>` when the other end is not in that tab,
  never twice in one tab; at most 2,000 entries per tab, oldest dropped. `tabId` stays the tab the entry is under.
- Limits as today: 8 recipients, the per-sender limit, the shared tabs' per-tab limit, all counted as today.
- The note: today's flat list of the harness's tabmates; grouped by tab only for a harness in more than one tab, each
  tabmate once, under the first of those tabs it is in. Then `N more in other tabs: \`harness send\` lists them.` (left
  out at 0). A harness alone in its tab while the account has others gets a note with only that line; alone in an
  account with no other harness, no note, as today. The signature leaves N out. `harness send` alone lists every
  harness by tab, own tabs first, each once, at most 200, then `N more`.
- An older computer (no account mark in its `who` answer): `keys` to it always refused, in a tab too; `send` to it
  outside a tab both share refused; in-tab `send` and `show` by name work; one that answers no `who` is offline.
- Settings: label `Agent Messages`, line `Agents in your account message each other.`
- Refusals, one line each with a stable code (spec section 10). The spec's lines verbatim:
  `No harness named "x" in your account. harness send lists them.` (UNKNOWN_RECIPIENT),
  `"x" could be A-1a2b or A-9f3c.` (AMBIGUOUS_RECIPIENT), `Only a harness that leads a tab presses keys.` (NOT_LEADER),
  `<name> leads a tab: ask the person.` (LEADS_TAB), `<name> is another account's.` (OTHER_ACCOUNT),
  `That request did not come from the computer it names.` (NOT_YOURS), `Update Harness on <computer>.` (TOO_OLD);
  offline and `MESSAGES_OFF` as today. Copy the spec does not give is this plan's draft, checked by the final review.
- Bounds: the directory is the desk's 24 tabs × 64 panes; `who` at most once a minute per computer, at most 64 agent
  ids per ask; the list 200; the note its own tabs plus one line; a log entry's tabs at most 64, its marks at most 8.
- Logs and measures: codes and counts only, never a name, an id or content. Each refusal logs one line with its code.
- Outside the core: no file in `cli/src/core/` changes, `cli/src/architecture.coreFiles.txt` is unchanged, no request
  or rule is added to the core. The one core-loaded change is the measure vocabulary (Task 4), which the PM approved
  (option (a), 2026-12-10) on these terms: the new names go only into `cli/src/lib/productUsageContract.ts`, its
  identical backend copy `backend/src/types/productUsage.ts`, and `SERVICE_METRICS` in `cli/src/lib/serviceMetrics.ts`;
  nothing else in the core; the PR carries a `cli-core` local receipt at its head; the backend contract is released
  before the CLI that sends the names.
- No new timer, poll or backend read. Names are computed once per request and once per note pass, never per teammate.
- Platforms: macOS, Linux, Windows (ConPTY through the pty host). English in code, docs and GitHub.

### Calls this plan makes (the spec left them to the builder or did not say; the leader may reverse any)

1. The log field: an entry on disk carries `tabs?: LogTab[]` (`{ tabId, other?: { way: 'to' | 'from', tabIds } }`); a
   history row carries `tabId` (the tab it is under) and `otherTabs?: { way, tabIds }`; `messages_changed` adds
   `tabIds` (every tab the entry is under here). An entry with no `tabs` is under `message.tabId` alone, as today.
   Readers (searched): `history` and `messages_changed` are read only by Desktop (`app_state.dart` hands the frame to
   `agent_messages/agent_messages.dart`), which filters rows by `tabId` and ignores fields it does not know; the phone
   reads neither; `recentFor` reads the stored entries, whose `message` is unchanged.
2. The `who` mark: `accountScope: true` in the answer to another of the account's computers, never through a shared tab.
3. `show` resolves through a new local-only `agent_messages` action, `resolve`.
4. The message's primary tab (`tabId` on the wire): a tab both ends share, else the sender's first own tab; for keys,
   a tab both share, else the first tab the leader leads, else the leader's first own tab.
5. Copies go only under the account's own tabs. A message whose primary tab is another account's is logged as today.
6. A harness whose name its computer has not told: `harness-<id4>`.
7. Key entries with `C-c` already in a log still read; `C-c` is refused everywhere it would be pressed.
8. An own harness that is only in another account's tab: `keys` refused with today's `THEIR_TAB` line; `show` and the
   receiving side treat it as not in the account.
9. A hand-over the receiver refuses `NOT_YOURS` fails at once with that line: no try changes it.
10. Agent-facing text names an unnamed tab `another tab`; a named one `"<name>"`.
11. `harness send`'s list shows, for a tab the sender is not in, the account's own harnesses only: another account's
    harness is reached only in its tab.
12. The switch's place: the enum's order (after Share button, before Hachi).
13. The note of a harness alone in its tab (the leader's answer 2) is that one line under the mark every note starts
    with: `[Harness] N more in other tabs: \`harness send\` lists them.` Its signature is a fixed one, so it is given
    once, and again only when the harness gets a tabmate or loses the line.
14. N counts the account's harnesses that share no tab with the harness; 0 for a harness not in the account (one only
    in another account's tab reaches nobody outside that tab).
15. A grouped note heads each group `  "<name>":` (an unnamed tab: `  a tab with no name:`; two or more unnamed tabs
    share one heading, `  tabs with no name:`), its rows indented two more; a tab with no tabmate row has no heading.
    Draft copy, checked by the final review.
16. `tell`, `started` and `handed` refuse a relayed request whose named computer is not the relay's record with
    `NOT_YOURS` and the spec's not-yours line, checked right after the request parses and before anything it changes
    or answers (a `handed` already recorded included).

## Review Focus

1. **A computer whose pairing record carries no machine id** (no `Asker.machine`): every hand-over, key command,
   `tell`, `started` and `handed` from it is refused `NOT_YOURS`; the person sees that line on the message, not a
   hand-over retried as "away" forever. Tests: Task 8 `… from an asker that carries no machine`, Task 10 `refuses a
   hand-over whose asker carries no machine`, `a hand-over refused NOT_YOURS fails at once`.
2. **A harness that moves from one tab to another while a message waits for it** stays reachable (account scope); one
   taken out of every tab is held 5 minutes, then fails. Test: Task 10 `the mailbox keeps a message whose recipient
   moved tabs, and holds then fails one whose recipient left every tab`.
3. **Names learned late or clashing**: a computer away names its harnesses `harness-1a2b` until it answers; two `api`
   whose ids share 4 characters become `api-1a2b3` and `api-1a2b9`; an id prefix of 6 still finds either. Tests: Task 2
   `extends both ids until they differ`, `names a harness its computer has not told harness-<id4>`, `id prefix`.
4. **A stopped harness in a tab that no `who` answer names**: its computer is still asked at most once a minute however
   many sends, shows and key commands need its names. Test: Task 10 `asks each computer for names at most once a minute`.
5. **An older leader's command into an updated computer**: its `C-c` is answered `BAD_KEY` (a code every sender knows)
   and a leader target `LEADS_TAB`; nothing is pressed. Test: Task 12 `an older leader's C-c is refused BAD_KEY`.

---

## Tasks

| Task | Depends on | Effort |
|---|---|---|
| 1 The account in the directory (`directory.ts`) | none | xhigh |
| 2 Names `Name-xxxx` and matching (`accountNames.ts`) | none | high |
| 3 Log tabs: an entry under each end's tabs (`logTabs.ts`, `store.ts`) | none | xhigh |
| 4 Measure names (contract, backend copy, `serviceMetrics.ts`) | none | high |
| 5 Key rules: no `C-c`, the new refusals (`keys.ts`, `keysCommand.ts`) | 3, 4, 8 | high |
| 6 The receiving computer for keys (`keyPress.ts`) | 1, 3, 5 | xhigh |
| 7 The sending computer for keys (`keySend.ts`) | 2, 3, 5 | xhigh |
| 8 `tell`, `started`, `handed`: the sender's computer from the relay's record | none | xhigh |
| 9 Service: one name per harness | 2 | high |
| 10 Service: `send` and the hand-over across the account | 1, 8, 9 | xhigh |
| 11 Service: the log under both ends' tabs, and the arriving header | 3, 10 | xhigh |
| 12 Service: keys wiring | 6, 7, 11 | xhigh |
| 13 `show` by account name (service `resolve`, `harness show`) | 10 | xhigh |
| 14 The note: grouped for a harness in several tabs, its count; `harness send`'s list | 10 | high |
| 15 Count the measures | 4, 7, 10, 13 | high |
| 16 Desktop: the switch back in Settings | none | medium |
| 17 Desktop: the cross-tab mark in Show Agent Messages | none | high |
| 18 Desktop: the design doc and its gallery | 16, 17 | medium |
| 19 Help, usage and docs copy | none | medium |
| 20 End to end: two computers, two tabs | 12, 13, 14 | high |

Longest chain of real dependencies: 2 → 9 → 10 → 11 → 12 → 20 (six tasks).

**Order on shared files** (a task that shares a file with another runs after it, in this order, whatever their
dependencies; none of these is a dependency of its own):
- `cli/src/messages/service.ts`: 8, 9, 10, 11, 12, 13, 14, 15. Also `service.spec.ts` (8, 9, 10, 14),
  `service.keys.spec.ts` (9, 10, 12), `service.sharedTabs.spec.ts` (9, 10, 14), `service.files.spec.ts` (9, 10),
  `service.account.spec.ts` (created by 10; then 11, 13, 14, 15).
- `cli/src/messages/model.ts` and `model.spec.ts`: 8, 11, 14.
- `cli/src/messages/keySend.ts` and `keySend.spec.ts`: 5, 7, 15.
- `cli/src/agentClient/commands.ts` and `commands.spec.ts`: 13, then 19.

Every other file belongs to one task.

---

### Task 1: The account in the directory (`cli/src/messages/directory.ts`)

**Files:**
- Modify: `cli/src/messages/directory.ts`
- Create: `cli/src/messages/directory.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  /** The account's own part of the directory (spec section 1). */
  export interface AccountScope {
    /** The account's own tabs (never one another account shares here: `id === sharedTabId`), each with only its own
     *  panes: no `accountId`, on one of the account's machines. */
    tabs: DirectoryTab[]
    /** Every harness of those tabs, once by agent id, in directory order. */
    members: Member[]
  }
  export function accountScope(directory: Directory, own: (machineId: string) => boolean): AccountScope
  export function accountTabsOf(scope: AccountScope, member: Member): DirectoryTab[]
  export function inAccount(scope: AccountScope, member: Member): boolean
  /** The `leader` of one of `scope.tabs`, listed in that tab as its own pane. */
  export function leads(scope: AccountScope, member: Member): boolean
  // MessageDirectory:
  ownMachine(machineId: string): boolean   // this computer (deps.self) or one the last read lists
  account(): AccountScope                  // empty while off or unread; one value per settle
  // DirectoryDeps: self?(): string
  ```

- [ ] **Step 1: Write the failing tests** in `directory.spec.ts` (a `MessageDirectory` over a fake `read`, `self: () => 'm1'`,
  machines `m1`, `m2`):
  - `the account is its own tabs and its own harnesses, never another account's`: desk tab `app` (panes m1/lead, m2/api),
    the account's own shared tab `ops` (`sharedTabId: 's1'`, panes m1/ops and Bob's `{machineId:'mB',agentId:'bob',accountId:'u-bob'}`),
    another account's tab (`id === sharedTabId === 's2'`, panes m1/guest with `accountId` of this account, Bob's
    `bob2`) → `tabs.map(t => t.id)` is `['app', 'ops']`, `members` is `[m1/lead, m2/api, m1/ops]`.
  - `a pane on a computer the account does not list is not the account's` (pane on `m9`) → not in `members`.
  - `each harness once, by agent id` (m1/lead in `app` and `ops`) → once.
  - `leads: the leader of an own tab, listed there as its own` → true for `app`'s leader m1/lead; false for a leader
    `null`; false for a leader not among its tab's panes; false for a `leader` naming Bob's pane; false for a `leader`
    set on another account's tab (`id === sharedTabId`) naming m1/guest.
  - `off, there is no account` (`on: () => false`) → `members` `[]`, `tabs` `[]`.
  - `logs the directory's size at each read, counts only` → one line `[agent-messages] directory · 4 panes · 3 tabs`.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/messages/directory.spec.ts` → FAIL (`accountScope` is not exported).
- [ ] **Step 3: Implement** the exports and the two methods. `own` is `ownMachine`. The log line once per good read,
  never on a cached answer. Comments say why (the PM's condition: leadership from the account's own tab data only).
- [ ] **Step 4: Run** the spec → PASS; also `npx vitest run src/messages/service.spec.ts` (nothing changes).
- [ ] **Step 5: Commit** `Agent Messages: the account's own tabs and leaders in the directory`.

---

### Task 2: Names and matching (`cli/src/messages/accountNames.ts`)

**Files:**
- Create: `cli/src/messages/accountNames.ts`, `cli/src/messages/accountNames.spec.ts`

**Interfaces:**
- Consumes: `Member` (`directory.ts`), `cleanName` (`roster.ts`), `shown` (`model.ts`).
- Produces:
  ```ts
  export const NAME_ID_CHARS = 4
  export const UNKNOWN_NAME = 'harness'
  export const AMBIGUOUS_SHOWN = 6
  /** `name`: the display name, '' when not known; `account`: another account's label (`bob`). */
  export interface NameEntry { member: Member; name: string; account?: string }
  /** Each entry's name, by `${machineId}/${agentId}`. */
  export function nameAll(entries: readonly NameEntry[]): Map<string, string>
  /** `name` is the harness's full name (`api-1a2b`); `bare`, its display name in lower case. */
  export function matchNamed<M extends { member: Member; name: string; bare?: string }>(wanted: string, mates: readonly M[]): M[]
  export function ambiguousText(wanted: string, found: ReadonlyArray<{ name: string }>): string
  export function cutShort(name: string, wanted: string): boolean   // moved from service.ts as it is
  ```

- [ ] **Step 1: Write the failing tests:**
  - `names each harness <name>-<first 4 of its id>`: `api` 1a2b3c4d, `web` 9f3c0000 → `api-1a2b`, `web-9f3c`.
  - `extends both ids until they differ`: `api` 1a2b3c4d and `API` 1a2b9f00 → `api-1a2b3`, `API-1a2b9`; ids
    1a2b3c4d and 1a2b3c99 → `-1a2b3c4`, `-1a2b3c9`. A third harness `api` 77aa… keeps `api-77aa`.
  - `names another account's harness <account>/<name>-<id4>`: `{name:'web', account:'bob'}` b0b0aaaa → `bob/web-b0b0`.
  - `names a harness its computer has not told harness-<id4>` (`name: ''`).
  - `takes out what could redraw a terminal`: name `\x1b[2Japi`, id `\x1b[2J1a2b…` → `api-1a2b`.
  - `matchNamed`, over `api-1a2b`, `api-9f3c`, `web-77aa`, `bob/db-b0b0` (bare `api`, `api`, `web`, `db`):
    `API-1A2B` → api-1a2b; `web` → web-77aa (bare, one harness has it); `api` → both (bare taken by two, then prefix);
    `api-9` → api-9f3c; `bob/d` → bob/db-b0b0; `9f3c00` (an id prefix of 6) → api-9f3c; `9f3c0` → none; a Codex
    title cut short `claude-code-2026-10-1...` matched by `claude-code-2026-10-12`.
  - `ambiguousText`: two → `"api" could be api-1a2b or api-9f3c.`; three → `"a" could be a-1, a-2 or a-3.`;
    eight → the first six, then `or 2 more.`
- [ ] **Step 2: Run** `cd cli && npx vitest run src/messages/accountNames.spec.ts` → FAIL (no module).
- [ ] **Step 3: Implement.** Collisions are case-insensitive and counted within the whole list; the id part is
  `cleanName(agentId)`; a name with nothing left after cleaning is `UNKNOWN_NAME`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `Agent Messages: one name per harness, Name-xxxx, and how a name is matched`.

---

### Task 3: Log tabs (`cli/src/messages/logTabs.ts`, `store.ts`)

**Files:**
- Create: `cli/src/messages/logTabs.ts`, `cli/src/messages/logTabs.spec.ts`
- Modify: `cli/src/messages/store.ts`, `cli/src/messages/store.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface OtherTabs { way: 'to' | 'from'; tabIds: string[] }   // at most 8
  export interface LogTab { tabId: string; other?: OtherTabs }
  export const LOG_TABS_MAX = 64
  /**
   * The tabs one computer writes an entry under (spec section 3). The sender's own tabs when it is here, then each
   * recipient-here's, each tab once (the sender's rule wins a tab both give). A sender's tab is marked `to` the first own
   * tab of each recipient not in it; a recipient's, `from` `primary` when the sender is not in it. [] when `primary`
   * is not an own tab, or the answer is `primary` alone unmarked: the entry is then under `message.tabId`, as before.
   */
  export function logTabsFor(input: { from: Member; to: readonly Member[]; here: (m: Member) => boolean;
    primary: string; tabsOf: (m: Member) => readonly string[] }): LogTab[]
  export function parseLogTabs(value: unknown): LogTab[] | null
  // store.ts
  export interface Entry { message: Message; statuses: DeliveryStatus[]; tabs?: LogTab[] }
  record(message: Message, tabs?: readonly LogTab[]): Entry
  tabsOf(entry: Entry): string[]
  /** Each entry under `tabId` (every tab when null), oldest first, once per tab it is under. */
  rows(tabId: string | null): Array<{ entry: Entry; tabId: string; other?: OtherTabs }>
  ```

- [ ] **Step 1: Write the failing tests** (`logTabs.spec.ts`, own tabs `T1`..`T4`):
  - `a sender and recipient who share a tab: once there, and marked in the sender's other tab` → `[{T1}, {T2, to [T1]}]`.
  - `the sender's computer, recipient elsewhere in another tab` → `[{T1, other: {way:'to', tabIds:['T3']}}]`.
  - `the receiving computer: each of the recipient's tabs, from the sender's` (recipient in T3, T4; primary T1) →
    `[{T3, from [T1]}, {T4, from [T1]}]`.
  - `both ends here, two tabs, each once` → `[{T1, to [T3]}, {T3, from [T1]}]`.
  - `both ends here, one tab: as before` → `[]`.
  - `a message in another account's tab: as before` (primary not an own tab) → `[]`.
  - `several recipients: each one's first tab, once, at most 8`.
  - `parseLogTabs` refuses a non-array, more than 64, a tab id over 64 characters, a `way` other than to/from, more
    than 8 `tabIds`.

  And in `store.spec.ts`:
  - `an entry is under each of its tabs, once` → `rows('T1')`, `rows('T3')` one row each with its `other`; `rows('T2')` none.
  - `keeps each tab's newest 2,000, counting an entry in each tab it is under`: 2,000 in T1, then one in T1 and T3 → the
    oldest leaves T1; an entry whose last tab is dropped is deleted; one still waiting is kept.
  - `an entry from before log tabs is under its message's tab`.
  - `reads back the tabs it saved; a bad tabs field is dropped and the entry kept under its message's tab`.
  - `what a release without log tabs reads`: the saved entry's `message` parses with `parseMessage` and its `tabId` is
    the primary tab.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/messages/logTabs.spec.ts src/messages/store.spec.ts` → FAIL.
- [ ] **Step 3: Implement.** `record` on a known id changes nothing (a retry is the same entry). Pruning walks each tab
  of the new entry: past 2,000, the oldest not waiting loses that tab, and goes once it is under none.
- [ ] **Step 4: Run** → PASS; also `npx vitest run src/messages/` (store's callers unchanged).
- [ ] **Step 5: Commit** `Agent Messages: an entry kept under each end's tabs, each tab bounded at 2,000`.

---

### Task 4: Measure names

Approved by the PM (option (a), 2026-12-10). Only these three files change in the core's list; nothing else there.

**Files:**
- Modify: `cli/src/lib/productUsageContract.ts`, `backend/src/types/productUsage.ts` (byte for byte the same),
  `cli/src/lib/serviceMetrics.ts`
- Create: `cli/src/lib/serviceMetrics.spec.ts` (no spec tests `SERVICE_METRICS` today)
- Test: `backend/src/lib/productUsage.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const AGENT_KEYS_REFUSALS = [...today's, 'leads_tab'] as const
  export const AGENT_MESSAGES_REFUSALS = ['unknown', 'ambiguous', 'other_account', 'not_yours', 'too_old'] as const
  export const PRODUCT_USAGE_AGENT_MESSAGES_METRICS = ['agent_messages_sent_across_tabs', 'agent_messages_show_by_name',
    'agent_keys_sent_across_tabs', ...AGENT_MESSAGES_REFUSALS.map(r => `agent_messages_refused_${r}` as const)] as const
  // PRODUCT_USAGE_METRICS and SERVICE_METRICS include them.
  ```

- [ ] **Step 1: Failing tests:** `SERVICE_METRICS` holds `agent_messages_sent_across_tabs`, `agent_keys_refused_leads_tab`
  and each `agent_messages_refused_<reason>`; the backend accepts a report naming them (`productUsage.test.ts`).
- [ ] **Step 2: Run** `cd cli && npx vitest run src/lib/serviceMetrics.spec.ts` and
  `cd backend && npx vitest run src/lib/productUsage.test.ts` → FAIL.
- [ ] **Step 3: Implement** in both contract copies and `SERVICE_METRICS`.
- [ ] **Step 4: Run** both → PASS, and the byte-for-byte test (`keeps the client and server vocabulary identical`);
  then `cd cli && npm run test:core` (the `cli-core` gate these two core-listed files need) → PASS.
- [ ] **Step 5: Commit** `Measures: Agent Messages across the account, named`.

---

### Task 5: Key rules (`cli/src/messages/keys.ts`, `keysCommand.ts`)

**Files:**
- Modify: `cli/src/messages/keys.ts`, `cli/src/messages/keysCommand.ts`, `cli/src/messages/keySend.ts` (its `REASONS`
  map only, which must name every code)
- Test: `cli/src/messages/keys.spec.ts`, `cli/src/messages/keysCommand.spec.ts`, `cli/src/messages/keySend.spec.ts`
  (`metricOf` cases only)

**Interfaces:**
- Consumes: `LogTab` (Task 3); `AGENT_KEYS_REFUSALS` with `leads_tab` (Task 4); `NOT_FROM_ASKER` (Task 8), the
  `NOT_YOURS` line.
- Produces:
  ```ts
  export const KEY_NAMES = ['Enter', 'Esc', 'Up', 'Down', 'Left', 'Right', 'Tab', '0', …, '9'] as const   // no 'C-c'
  export const KEYS_LIST = 'Enter, Esc, Up, Down, Left, Right, Tab, 0-9'
  export type KeysCode = 'USAGE' | 'BAD_KEY' | 'ONE_DIGIT' | 'TOO_MANY_KEYS' | 'RATE_LIMITED' | 'NOT_LEADER' | 'LEADS_TAB'
    | 'UNKNOWN_RECIPIENT' | 'OTHER_ACCOUNT' | 'THEIR_TAB' | 'NOT_YOURS' | 'TOO_OLD' | 'CHANGED' | 'OFFLINE'
    | 'UNCONFIRMED' | 'NOT_RUNNING' | 'KEY_NOT_TAKEN' | 'PANE_BUSY' | 'TEAMMATE_OFF' | 'DIRECTORY_UNAVAILABLE'
    // NOT_IN_TAB and FOREIGN_TAB are gone: UNKNOWN_RECIPIENT and OTHER_ACCOUNT say them now.
  export function keysRefusal(code: KeysCode, said: { name?: string; key?: string; retryIn?: number; computer?: string }): string
  export interface KeysEntry { id: string; tabId: string; from: Sender; to: Recipient; keys: KeyName[]; at: number; tabs?: readonly LogTab[] }
  // parseKeysEntry still reads `C-c` (an entry from before); checkKeys and parseKeyPress do not.
  ```
  `REASONS`: `UNKNOWN_RECIPIENT: 'not_in_tab'`, `OTHER_ACCOUNT: 'not_yours'`, `THEIR_TAB: 'not_yours'`,
  `LEADS_TAB: 'leads_tab'`.

- [ ] **Step 1: Failing tests:**
  - `C-c is no key harness keys sends` → `checkKeys(['C-c'])` is `{ code: 'BAD_KEY', key: 'C-c' }`; `keysRefusal('BAD_KEY',
    {key:'C-c'})` is `C-c is not a key harness keys sends: Enter, Esc, Up, Down, Left, Right, Tab, 0-9`.
  - `a C-c entry already in the log still reads` → `parseKeysEntry` of one with `keys: ['C-c']` keeps it.
  - `each refusal's line`: NOT_LEADER → `Only a harness that leads a tab presses keys.`; LEADS_TAB `{name:'pm-0c1d'}` →
    `pm-0c1d leads a tab: ask the person.`; OTHER_ACCOUNT `{name:'bob/web-b0b0'}` → `bob/web-b0b0 is another account's.`;
    NOT_YOURS → `NOT_FROM_ASKER`, `That request did not come from the computer it names.`; TOO_OLD `{computer:'laptop'}` →
    `Update Harness on laptop.`; UNKNOWN_RECIPIENT `{name:'x'}` → `No harness named "x" in your account. harness send lists them.`
  - `metricOf`: LEADS_TAB → `agent_keys_refused_leads_tab`; OTHER_ACCOUNT → `agent_keys_refused_not_yours`;
    UNKNOWN_RECIPIENT → `agent_keys_refused_not_in_tab`.
  - `KEYS_USAGE` (draft copy): its rule line reads `Only a harness that leads a tab, into one that leads none, on your own computers.`
- [ ] **Step 2: Run** `cd cli && npx vitest run src/messages/keys.spec.ts src/messages/keysCommand.spec.ts src/messages/keySend.spec.ts` → FAIL.
- [ ] **Step 3: Implement.** `KEYS_TIMES`, `KEYS_LIMITS` and the log line unchanged.
- [ ] **Step 4: Run** → PASS (the rest of `keySend.spec.ts` may still name NOT_IN_TAB: change only what no longer compiles).
- [ ] **Step 5: Commit** `Agent Messages: keys without C-c, and the refusals of keys across the account`.

---

### Task 6: The receiving computer for keys (`cli/src/messages/keyPress.ts`)

**Files:**
- Modify: `cli/src/messages/keyPress.ts`
- Test: `cli/src/messages/keyPress.spec.ts`

**Interfaces:**
- Consumes: `accountScope`, `accountTabsOf`, `inAccount`, `leads` (Task 1); `logTabsFor` (Task 3); Task 5's codes.
- Produces: `createKeyPress(deps): (request: KeyPressRequest, asker: string) => Promise<KeyPressResult>`. `asker`: the
  relay's record of the asking computer (`Asker.machine.machineId`; `''` when the relay named none; this computer's
  own id for a command from a pane here). `KeyPressDeps` unchanged but for `record(entry: KeysEntry, …)`, whose entry now
  carries `tabs`.

- [ ] **Step 1: Failing tests** (directory: own tab `app` {m2/lead leader, m2/other}, own tab `web` {m1/builder,
  m1/pm leader}, this computer m1; another account's tab `s2` whose leader field names m2/other):
  - `refuses a non-leader that claims to lead: a request naming another computer's leader, from a computer that is not
    it` → `from: m2/lead`, `asker: 'm3'` (an own machine) → `NOT_YOURS`, the door never called. **The PM's red test.**
  - `refuses a request the relay named no computer for` (`asker: ''`) → `NOT_YOURS`.
  - `a leader of one tab presses keys in a harness that leads no tab in another` → m2/lead into m1/builder, asker m2 →
    `{ state: 'sent' }`; recorded with `tabId: 'app'`, `tabs: [{ tabId: 'web', other: { way: 'from', tabIds: ['app'] } }]`.
  - `refuses a leader into a leader, the PM's case` → into m1/pm → `LEADS_TAB`, recorded, door never called.
  - `refuses a non-leader` → from m2/other → `NOT_LEADER`.
  - `another account's roster never makes a leader` → from m2/other, whose only leadership is `s2`'s → `NOT_LEADER`.
  - `refuses a target that is not the account's` → m1/guest, only in `s2` → `OTHER_ACCOUNT`.
  - `judges in the spec's order`: a non-leader into a leader → `NOT_LEADER`, not `LEADS_TAB`.
  - Today's cases kept: fresh directory read, `CHANGED`, `NOT_RUNNING`, the deadline, a command arriving twice.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/messages/keyPress.spec.ts` → FAIL.
- [ ] **Step 3: Implement** the order: target here (else `NOT_YOURS`, as today), on, fresh read, `asker === from.machineId` and `ownMachine`, the
  record's tab (call 4), `leads(from)`, `!leads(to)`, `inAccount(to)`, then today's live, engine, deadline and door.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `Agent Messages: the target computer judges keys from its own tabs and the relay's record`.

---

### Task 7: The sending computer for keys (`cli/src/messages/keySend.ts`)

**Files:**
- Modify: `cli/src/messages/keySend.ts`
- Test: `cli/src/messages/keySend.spec.ts`

**Interfaces:**
- Consumes: `matchNamed`, `ambiguousText` (Task 2); `LogTab` (Task 3); Task 5's codes.
- Produces (`KeySendDeps` changes):
  ```ts
  export interface Mate { member: Member; name: string; bare?: string; engine: string; known: boolean }
  mates(me: Member): Promise<Mate[]>   // the account's harnesses and the sender's shared-tab teammates, named
  match(name: string, mates: Mate[]): Mate[]   // matchNamed
  /** The command's tab and the tabs it is logged under here; null for an own harness only in another account's tab. */
  logTabs(me: Member, mate: Member): { tabId: string; tabs: LogTab[] } | null
  /** What the target computer's last `who` answer said: the account mark, none, or no answer. */
  scope(machineId: string): 'account' | 'old' | 'unknown'
  computer(machineId: string): string
  pressHere(request: KeyPressRequest, asker: string): Promise<KeyPressResult>
  // `tabOf` is gone.
  ```

- [ ] **Step 1: Failing tests:**
  - `names the target over the whole account` → a mate in another tab on m2 → `press_account` asked of m2 with `to.name` its `Name-xxxx`.
  - `refuses a name no harness has` → `No harness named "nobody" in your account. harness send lists them.`, nothing asked.
  - `refuses a name two harnesses could be, naming at most six` → `AMBIGUOUS_RECIPIENT` with `ambiguousText`.
  - `refuses another account's harness and one on a computer shared with this one` → `OTHER_ACCOUNT` both.
  - `refuses an own harness only in another account's tab` → `THEIR_TAB`.
  - `refuses keys to a computer whose Harness is older, in a tab too` (`scope` 'old') → `Update Harness on laptop.`,
    nothing asked, nothing taken of the rate.
  - `refuses as offline a computer that answered no who` (`scope` 'unknown') → `OFFLINE`, nothing asked.
  - `records the command under the leader's tabs` → `record` gets the entry with `tabs` from `logTabs`.
  - Today's cases kept (rate, timings, `UNCONFIRMED`, `CHANGED` forgets the name).
- [ ] **Step 2: Run** `cd cli && npx vitest run src/messages/keySend.spec.ts` → FAIL.
- [ ] **Step 3: Implement.** The order: pane, off, keys, name, read, match, foreign or shared computer, `logTabs`, a
  relayed target's `scope`, then today's time check, rate, request and record.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `Agent Messages: harness keys names any harness of the account and refuses an older computer first`.

---

### Task 8: `tell`, `started`, `handed`: the sender's computer from the relay's record

The same cause as the hand-over's and the keys' (the leader, 2026-12-10): these three take the asking computer from the
request (`tell`'s `from.machineId`, `started`'s `row.by.machineId`, `handed`'s `row.from.machineId`). Each is checked
against `Asker.machine`, which the service already receives (`services/process.ts`). The senders do not change: each is
asked through the sending computer's own daemon, over its pairing (`commands.ts` `recordMade`, `created` and `tell`;
`services/hachiHandOver.ts`), so the relay's record is that computer.

**Files:**
- Modify: `cli/src/messages/service.ts` (`started`, `handed`, `tell` and the request switch that calls them),
  `cli/src/messages/model.ts` (the line only)
- Test: `cli/src/messages/service.spec.ts` (the `a harness and the harnesses it started` and `harness tell` blocks:
  their relayed askers gain `machine: { machineId: 'm2', label: 'laptop' }`)

**Interfaces:**
- Produces:
  ```ts
  // model.ts: the spec's not-yours line (section 10), one copy for every path that refuses it.
  export const NOT_FROM_ASKER = 'That request did not come from the computer it names.'
  // service.ts: throws MessageError('NOT_YOURS', NOT_FROM_ASKER) unless the relay named a computer and it is `claimed`.
  function fromAsker(claimed: string, asker: Asker): void
  started(payload, asker: Asker); handed(payload, asker: Asker); tell(payload, asker: Asker)   // was `local: boolean`
  ```
  Task 10's `handedOver` and the file's chunks use `fromAsker`; Task 5's `keysRefusal('NOT_YOURS')` returns
  `NOT_FROM_ASKER`.

Three behaviors, each its own red test, then its fix (three red/green pairs):

- [ ] **Step 1: Red** `started: refuses a record whose starter's computer is not the one the relay names`: `row.by`
  on m2, asker `{ local: false, owner: true, machine: { machineId: 'm3', label: 'desk' } }` → `{ error: 'NOT_YOURS',
  detail: 'That request did not come from the computer it names.' }`, and the lineage holds no new row; the same from an
  asker that carries no machine. Run `cd cli && npx vitest run src/messages/service.spec.ts -t "relay names"` → FAIL
  (`{ recorded: true }`). Commit the test.
- [ ] **Step 2: Green** `fromAsker(row.by.machineId, asker)` after the record parses. Run → PASS. Commit.
- [ ] **Step 3: Red** `handed: refuses a hand-over whose Hachi's computer is not the one the relay names`: a row
  Hachi on m2 started is recorded here; `handed` with `row.from` m2/hachi, asker machine m3 → `NOT_YOURS` with that line,
  `lineage.handedAt` still null; asked again by m3 after m2 handed it → `NOT_YOURS`, not `{ handed: true }`; no machine →
  `NOT_YOURS`. Run → FAIL. Commit the test.
- [ ] **Step 4: Green** `fromAsker(row.from.machineId, asker)` after the record parses, before the already-handed answer.
  Run → PASS. Commit.
- [ ] **Step 5: Red** `tell from another computer: refuses a starter whose computer is not the one the relay names`:
  `from` m2/phone (which started `api` here), asker machine m3 → `NOT_YOURS` with that line, nothing queued, the
  starter's rate untouched; no machine → `NOT_YOURS`. A tell from a pane here is unchanged. Run → FAIL. Commit the test.
- [ ] **Step 6: Green** in `tell`'s relayed branch, after `NOT_FROM_THERE`: `fromAsker(claimed.machineId, asker)`.
  Run → PASS. Commit.
- [ ] **Step 7: Run** `npx vitest run src/messages/ src/services/agentCleanup.spec.ts src/agentClient/commands.spec.ts`
  → PASS (the senders' own specs, unchanged).

Commits: `Agent Messages: started takes the starter's computer from the relay's record`, then `handed …`, then `tell …`
(each red, then green).

---

### Task 9: Service: one name per harness

**Files:**
- Modify: `cli/src/messages/service.ts`
- Test: `cli/src/messages/service.spec.ts`, `service.sharedTabs.spec.ts`, `service.files.spec.ts`,
  `service.keys.spec.ts` (only the names they expect)

**Interfaces:**
- Consumes: `nameAll`, `matchNamed`, `ambiguousText`, `cutShort` (Task 2).
- Produces: `distinct(me, members)` returns mates whose `name` is the full name and `bare` the display name in lower
  case; `harness` and `marker` (task markers) stay exactly as today. `ownName(me, members)` is `me`'s full name. One
  name map per request and per note pass, over every harness of the directory as it is now. `matchMates` and
  `cutShort` leave `service.ts`.

- [ ] **Step 1: Failing tests** (`service.spec.ts`, two harnesses titled `api` on m1 and m2, ids `1a2b…`, `9f3c…`):
  - `names each teammate Name-xxxx in the note, the sender line and the answer` → the note's rows `api-1a2b`,
    `api-9f3c`; a message's header `[m… from lead-<id4> · …]`; `send`'s answer `recipients[0].name` is `api-1a2b`.
  - `refuses a name two teammates have` → `"api" could be api-1a2b or api-9f3c.`
  - `a bare name one teammate has still works` → `web` delivered.
  - `task markers keep their names` → the note's `Assignees in this marker:` markers are today's
    (`alice/api-1a2b3c4d` style), each `for <Name-xxxx>`.
  - Shared tab: `another account's harness is <account>/<name>-<id4>` (`service.sharedTabs.spec.ts`).
- [ ] **Step 2: Run** `cd cli && npx vitest run src/messages/service.spec.ts src/messages/service.sharedTabs.spec.ts` → FAIL.
- [ ] **Step 3: Implement**; update the other specs' expected names only.
- [ ] **Step 4: Run** `npx vitest run src/messages/` → PASS.
- [ ] **Step 5: Commit** `Agent Messages: every harness by its one name, Name-xxxx`.

---

### Task 10: Service: `send` and the hand-over across the account

**Files:**
- Modify: `cli/src/messages/service.ts`
- Create: `cli/src/messages/service.account.spec.ts` (its own `setup()`, as `service.keys.spec.ts` has; tabs `app` on
  m1 and `web` on m2; askers carry `machine: { machineId, label }`)
- Test: `service.spec.ts`, `service.files.spec.ts`, `service.sharedTabs.spec.ts`, `service.keys.spec.ts` (relayed
  askers gain `machine`; `who` counts follow the once-a-minute bound)

**Interfaces:**
- Consumes: Task 1's account view (`directory.account()`, `directory.ownMachine`), Task 9's names, Task 8's
  `fromAsker`.
- Produces:
  - `reach(me)`: the account's harnesses (when `me` is one) and `me`'s shared-tab teammates, once each; `address()`
    matches over it, the message's `tabId` by call 4.
  - The rule a receiver, the mailbox's look (`verdict`) and `acceptHandedOver` share:
    `carried(from, to, account?)` = a tab both share (as today, with `account` for another account's sender), or, for
    an own sender, both in the account.
  - `handedOver(value, asker: Asker)` refuses through `fromAsker(from.machineId, asker)`; `deliver`, `file_begin`
    and `file_chunk` from another computer pass their asker (the chunk's `stamped` is the relay's record). A message
    through another account's shared tab (`deliverFromTab`) keeps the roster and the relay's stamp, as today.
  - `whoAre` answers `accountScope: true` to another of the account's computers (its `ownMachine` path only).
  - `computerScope(machineId): 'account' | 'old' | 'unknown'`, from the last relayed `who` answer.
  - `learnNames` asks each computer at most once per `WHO_MS`, at most 64 ids, a caller that waits joining the ask in
    flight; `who` and the scope marks forget what left the directory at each change.

- [ ] **Step 1: Failing tests** in `service.account.spec.ts`:
  - `a message to a harness in another tab of the account, on another computer, is handed over` → `deliver` to m2.
  - `the receiving computer takes a hand-over between two harnesses of the account in different tabs` → queued.
  - `refuses a hand-over whose sender's computer is not the one the relay names` (`from` m1, asker machine m3) →
    `NOT_YOURS`, `That request did not come from the computer it names.`, nothing queued.
  - `refuses a hand-over whose asker carries no machine` (Review Focus 1).
  - `a hand-over refused NOT_YOURS fails at once, with its line` (the sender's status).
  - `a file's chunk comes only from the computer that began it`.
  - `another account's harness is still reached only in its shared tab` (a sender outside that tab →
    `No harness named "bob/…" in your account. harness send lists them.`).
  - `the mailbox keeps a message whose recipient moved tabs, and holds then fails one whose recipient left every tab`
    (Review Focus 2).
  - `an older computer: a message outside a tab both share is refused, nothing sent; one inside goes` → `who` answered
    without the mark → `Update Harness on laptop. Nothing was sent.`
  - `an older computer's tab refusal reads Update Harness on <computer>` (a failed status from a computer without the
    mark, for a recipient sharing no tab with the sender → code `TOO_OLD`, that line).
  - `answers who with the account mark to the account's computers, never through a shared tab`.
  - `asks each computer for names at most once a minute` (a stopped harness no answer names; ten sends → one `who`;
    one more after `WHO_MS`) (Review Focus 4).
  - `forgets the names of harnesses that left the directory`.
  - `logs each refusal by its code alone` → `[agent-messages] refused · UNKNOWN_RECIPIENT`, no name.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/messages/service.account.spec.ts` → FAIL.
- [ ] **Step 3: Implement**; give the other specs' relayed askers their `machine`.
- [ ] **Step 4: Run** `npx vitest run src/messages/` → PASS.
- [ ] **Step 5: Commit** `Agent Messages: send reaches every harness of the account; the relay names the sender's computer`.

---

### Task 11: Service: the log under both ends' tabs, and the arriving header

**Files:**
- Modify: `cli/src/messages/service.ts`, `cli/src/messages/model.ts`
- Test: `cli/src/messages/service.account.spec.ts`, `cli/src/messages/model.spec.ts`

**Interfaces:**
- Consumes: `logTabsFor`, `store.record(message, tabs)`, `store.rows` (Task 3); Task 10's account view.
- Produces:
  - `sendMessage` and `acceptHandedOver` record with `logTabsFor(...)` (tabs from `accountTabsOf`).
  - `history` answers `store.rows(tabId)`: each row the message with `tabId` its tab, `otherTabs` when marked.
  - `messages_changed` adds `tabIds: store.tabsOf(entry)` when they are not `[message.tabId]`.
  - `header(message, ownAccountId?, fromTab?)`, `rendered(message, ownAccountId?, filePath?, fromTab?)`: `fromTab` adds
    ` · from tab "<name>"` (` · from another tab` for an unnamed one; draft copy), given when the recipient is not in
    the message's tab.

- [ ] **Step 1: Failing tests:**
  - `logs a message under both ends' tabs, marked` → m1's `history` `app` row `otherTabs {way:'to', tabIds:['web']}`;
    m2's `web` row `{way:'from', tabIds:['app']}`; m2 has no `app` row of it.
  - `a harness in two tabs gets the entry once in each, never twice in one`.
  - `a message across tabs on one computer is in both tabs' logs, once each` (sender in `app`, recipient in `web`, both
    on m1) → m1's `app` row `to web`, `web` row `from app`.
  - `a message within one tab is logged as before` (no `otherTabs`, no `tabIds`).
  - `tells the windows every tab the entry is under` → the frame's `tabIds` `['web']` on m2.
  - `the arriving message names the tab it came from` → the typed text starts
    `[m… from lead-<id4> · Codex · studio · from tab "app"]`.
  - `model.spec.ts`: `header` with and without `fromTab`; an unnamed tab.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/messages/service.account.spec.ts src/messages/model.spec.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run src/messages/` → PASS.
- [ ] **Step 5: Commit** `Agent Messages: a message between tabs in both tabs' logs, marked from and to`.

---

### Task 12: Service: keys wiring

**Files:**
- Modify: `cli/src/messages/service.ts`
- Test: `cli/src/messages/service.keys.spec.ts`

**Interfaces:**
- Consumes: Tasks 6, 7 and 11.
- Produces: `press(payload, asker)` passes `asker.machine?.machineId ?? ''`; `keys` from a pane presses here with
  `self()`. `keySend`'s deps: `mates(me, name)` over `reach(me)` with `learnNamesFor` (it waits only for the computer of
  the one known harness `name` finds by its whole `Name-xxxx` or a 6+ agent-id prefix; any other name, bare or a name
  prefix, waits for every computer), `match: matchNamed`, `logTabs` by call 4 and `logTabsFor`, `scope: computerScope`,
  `computer: machineName`. `recordKeys` records `entry.tabs`. A `press` whose keys
  hold a key outside `KEY_NAMES` is answered `BAD_KEY`, not `INVALID_REQUEST`.

- [ ] **Step 1: Failing tests** (relayed askers with `machine`):
  - `a leader in one tab presses keys in a harness that leads no tab in another, on another computer`.
  - `the PM's case: a leader into another tab's leader is refused, pressed nowhere` → `pm-<id4> leads a tab: ask the person.`
  - `a non-leader that claims to lead is refused as not yours` (`press` from m2/lead, asker machine m3).
  - `an older leader's C-c is refused BAD_KEY, pressed nowhere` (Review Focus 5).
  - `keys to a computer without the account mark: Update Harness on <computer>, in a tab too`.
  - `the key entry is in both ends' tabs' logs` → `history` rows with `keys` and `otherTabs` on both computers.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/messages/service.keys.spec.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run src/messages/` → PASS.
- [ ] **Step 5: Commit** `Agent Messages: keys from a tab's leader into any harness of the account that leads none`.

---

### Task 13: `show` by account name

**Files:**
- Modify: `cli/src/messages/service.ts`, `cli/src/agentClient/commands.ts` (`showCommand` only)
- Test: `cli/src/messages/service.account.spec.ts`, `cli/src/agentClient/commands.spec.ts`

**Interfaces:**
- Produces:
  - `agent_messages` `{ action: 'resolve', name }`, local only (with `send`, `keys`, `wake` in the local list): on,
    fresh read, `learnNamesFor` over the account (only the computer of the one known harness the name finds by its
    whole `Name-xxxx` or a 6+ agent-id prefix; any other name waits for every computer), `matchNamed` over the
    account's harnesses and the directory's other accounts' harnesses. Answers `{ machineId, agentId, name, machine }`;
    refuses `MESSAGES_OFF`,
    `DIRECTORY_UNAVAILABLE`, `UNKNOWN_RECIPIENT`, `AMBIGUOUS_RECIPIENT`, `OTHER_ACCOUNT` (another account's harness, or
    one on a computer the account does not list).
  - `showCommand`: when `target()` throws `UNKNOWN_HARNESS` with no `--machine` and no program token, ask `resolve` of
    this computer's daemon. `MESSAGES_OFF`, `UNKNOWN_ACTION` or no answer: today's error. Another refusal: its code and
    line. A harness here: read from this daemon's list by id. Elsewhere: open that computer (`s.open(o.where,
    machineId)`) and read it by id, as `targetAway` does; `away` becomes that computer, so the next steps say
    `--machine <computer>`. Gone there: `GONE`, `<name> is no longer on its machine.` `wait`, `close`, `reply` and the
    rest are unchanged.

- [ ] **Step 1: Failing tests:**
  - service: `resolve names one harness of the account and its computer`; `refuses another account's harness`;
    `refuses a name no harness has`, `a name two could be`; `off, it says Agent Messages are off`; `is asked on this
    computer only` (a relayed asker → `LOCAL_ONLY`); `resolves a harness on a computer without the account mark` (its
    `who` answer has no `accountScope`: show by name still reads it, spec section 7).
  - commands: `shows a harness on another computer by its account name` (resolve → m2; m2's daemon lists it) → first
    line `builder on laptop: idle · Claude Code · started by person`; `a local name is read as before, never resolved`;
    `with Agent Messages off, a name not here says what it said before`; `another account's harness is refused with its
    line`; `--machine reads as before`.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/messages/service.account.spec.ts src/agentClient/commands.spec.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `Agent Messages: harness show reads any harness of the account by its name`.

---

### Task 14: The note: grouped by tab for a harness in several, its count; `harness send`'s list

**Files:**
- Modify: `cli/src/messages/service.ts` (`rosterOf`, `send` alone), `cli/src/messages/model.ts` (`note`, `Teammate`,
  the list)
- Test: `cli/src/messages/model.spec.ts`, `cli/src/messages/service.account.spec.ts`; `service.spec.ts` and
  `service.sharedTabs.spec.ts` only where a note of a harness in two tabs is now grouped (`names in the note only a tab
  the person named` keeps its head lines; `notes a shared tab's teammates …`, in `app` and `theirs`, gets its rows
  under the two headings)

**Interfaces:**
- Consumes: Task 1's `accountScope`, `accountTabsOf`, `inAccount`; Task 9's names; Task 10's `reach`.
- Produces:
  ```ts
  export const LIST_MAX = 200
  // Teammate gains `tab?: number`: the index in `tabs` of the first of the harness's tabs it is in.
  export function note(tabs, teammates, about = { youLead: false }, more = 0): string
  export function moreLine(more: number): string   // `${more} more in other tabs: \`harness send\` lists them.`
  export function accountList(groups: ReadonlyArray<{ tab: string; mine: boolean; names: readonly string[] }>,
    size: { panes: number; tabs: number }): string
  ```
  - `note`: one tab, today's flat rows, to the byte; more than one tab, the rows grouped under each tab's heading
    (call 15), in `tabs`' order, each teammate once under its `tab`, the width shared by all rows. `moreLine(more)`
    follows the rows (before `RULES`) when `more > 0`.
  - `rosterOf(agentId)`: `more` = the account's harnesses (`inAccount`) other than this one that share no tab with it;
    0 when it is not in the account (call 14). With tabmates, the note with `more`, signed as the note made with
    `more = 0`. Alone in its tabs with `more > 0`: the text `[Harness] ${moreLine(more)}` (call 13), signed by a fixed
    signature. Alone with `more = 0`: null, as today.
  - `send` alone answers `roster` = the note (or today's `No teammates in this tab yet.` when `rosterOf` is null),
    then a blank line, then `accountList` when the account has another harness. Draft copy: a head line `Every harness of
    your account, by tab (yours first):`; one line a tab, `  "app" (yours): builder-9f3c, other-77aa`; past 200 names,
    `…and 37 more (1,203 panes in 24 tabs).` A tab the sender is not in lists only the account's own harnesses
    (call 11).

- [ ] **Step 1: Failing tests:**
  - model: `the note of a harness in one tab is today's flat list` (the existing expectations, to the byte);
    `the note of a harness in two tabs groups its tabmates by tab, each once` (tabs `app`, `web`; `api-1a2b` in both,
    `db-77aa` in `web` → `  "app":` then `    api-1a2b …`, `  "web":` then `    db-77aa …`; `api-1a2b` once);
    `a tab with no tabmate row has no heading`; `the note says how many more are in other tabs, and nothing when none`
    (`more` 3 → the line `3 more in other tabs: \`harness send\` lists them.` before the rules; `more` 0 → no such
    line); `the list names at most 200, then how many more and the directory's size` (201 names → 200 names, then
    `…and 1 more (201 panes in 3 tabs).`).
  - service: `a harness alone in its tab, with others in the account, gets a note with only the count line` (`lead`
    alone in `app`, `builder` and `pm` in `web` → `rosterOf` text is exactly
    ``[Harness] 2 more in other tabs: `harness send` lists them.``); `a harness alone in an account with no other
    harness gets no note`; `the note's signature leaves out the count` (a harness added to another tab: no new note,
    alone or not; a tabmate added: a new note with the new count); `harness send alone lists every harness by tab, its
    own tabs first, each once`; `another account's harness is listed only in a tab the sender is in`; `a harness only
    in another account's tab counts no others` (its note has no count line).
- [ ] **Step 2: Run** `cd cli && npx vitest run src/messages/model.spec.ts src/messages/service.account.spec.ts` → FAIL.
- [ ] **Step 3: Implement**; update the two specs' grouped notes only.
- [ ] **Step 4: Run** `npx vitest run src/messages/` → PASS.
- [ ] **Step 5: Commit** `Agent Messages: the note counts the account's other harnesses; harness send lists them by tab`.

---

### Task 15: Count the measures

**Files:**
- Modify: `cli/src/messages/service.ts`, `cli/src/messages/keySend.ts`
- Test: `cli/src/messages/service.account.spec.ts`, `cli/src/messages/keySend.spec.ts`

**Interfaces:** Consumes Task 4's names. Counted on the computer that asked, through `core.count`, once each: a sent
message with a recipient sharing no tab with its sender (`agent_messages_sent_across_tabs`); a `resolve` answered
(`agent_messages_show_by_name`); a key command sent whose target shares no tab with its leader
(`agent_keys_sent_across_tabs`); a `send` or `resolve` refused for `UNKNOWN_RECIPIENT`, `AMBIGUOUS_RECIPIENT`,
`OTHER_ACCOUNT`, `TOO_OLD` (`agent_messages_refused_<reason>`); a hand-over, a file's chunk, a `tell`, `started` or
`handed` refused `NOT_YOURS` (Task 8's `fromAsker`), on the computer that refused it (`agent_messages_refused_not_yours`).

- [ ] **Step 1: Failing tests:** each counter once for its case, and nothing for a message within one tab.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/messages/service.account.spec.ts src/messages/keySend.spec.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `Measures: Agent Messages across the account, counted`.

---

### Task 16: Desktop: the switch back in Settings

**Files:**
- Modify: `desktop/lib/settings/experimental_features.dart`
- Test: `desktop/test/experimental_features_test.dart`, `desktop/test/shared_tab_invites_test.dart` (its
  `the switch's copy names inviting people` test goes: the spec's line replaces that copy)

**Interfaces:** `ExperimentalFeature.agentMessages('agent_messages', 'Agent Messages', 'Agents in your account message
each other.')`; `visibleInSettings` adds `agentMessages`.

- [ ] **Step 1: Failing click-through test** `Agent Messages is a switch in Experimental, off, that a click turns on and
  off for the account`: pump `ExperimentalSection(store:)` on `AccountSettings('a')`; `find.text('Agent Messages')` and
  `find.text('Agents in your account message each other.')` once each; the `ValueKey('experimental-agent_messages')`
  switch is off; tap it → `server.writes.last` is `('a', ExperimentalFeature.agentMessages, true)` and the switch is on;
  tap again → `false`, off.
- [ ] **Step 2: Run** `cd desktop && flutter test test/experimental_features_test.dart` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `flutter test test/experimental_features_test.dart test/shared_tab_invites_test.dart` → PASS.
- [ ] **Step 5: Commit** `Desktop: Agent Messages is back in Settings`.

---

### Task 17: Desktop: the cross-tab mark in Show Agent Messages

**Files:**
- Modify: `desktop/lib/agent_messages/agent_messages.dart`, `desktop/lib/agent_messages/agent_messages_view.dart`,
  `desktop/lib/state/app_state.dart` (the controller's wiring only)
- Test: `desktop/test/agent_messages_test.dart`, `desktop/test/agent_messages_view_test.dart`

**Interfaces:**
- Consumes the wire of call 1: a row's `otherTabs: {way: 'to'|'from', tabIds: [..]}`, a frame's `tabIds`.
- Produces:
  ```dart
  typedef AgentMessageOtherTabs = ({bool to, List<String> tabIds});
  // AgentMessage: final AgentMessageOtherTabs? otherTabs; fromJson reads it (any other shape: null, the row kept);
  // merge keeps the first non-null.
  // AgentMessagesController({..., String? Function(String deskTabId)? tabNameOf});
  String? otherTabsLabel(AgentMessage message);   // 'to web', 'from app', 'to web, ops'; an unknown tab 'another tab'
  ```
  `app_state.dart` wires `tabNameOf` to the tab strip's label (`workspaceTabNames`) of the tab whose desk id it is.
  A frame's `tabIds` counts traffic for each tab (through `deskTabOf`), so each open log reads again.
  Names (the leader): rows and the pane marks keep naming a harness by the app's own list (`nameOf`, then the daemon's
  name only for a harness the app does not list), as today. The service now writes `Name-xxxx` into a message's
  `from.name`/`to[].name`; Desktop reads no new name field and strips nothing.

- [ ] **Step 1: Failing tests:**
  - `agent_messages_test.dart`: `reads a row's other tabs, and keeps a row whose other tabs do not read`; `merge keeps
    the other tabs`; `a frame with tabIds counts traffic in each tab`; `names the other tab by the tab strip's label`.
  - `agent_messages_view_test.dart` (click-through): open the log of tab `web` holding a row from `lead` to `builder`
    with `otherTabs` from `app` → the row shows `from app` beside `lead → builder`, its semantics label holds it; a click
    on the row opens `builder`, as any row does.
  - Guards for the leader's answer 4, committed with the red tests (they pass before the change, and must after):
    `agent_messages_test.dart` `names a party the app lists by the app's name, not the message's Name-xxxx` (a row
    whose `from.name` is `lead-1a2b`, `nameOf` → `lead` → shown `lead`) and `marks the pane keys went into with the
    app's name` (a key entry from `lead-1a2b` → `⌨ lead`).
- [ ] **Step 2: Run** `cd desktop && flutter test test/agent_messages_test.dart test/agent_messages_view_test.dart` → the
  other-tabs tests FAIL, the two guards pass.
- [ ] **Step 3: Implement.** The mark follows the route in metadata type (` · from app`), one line, truncated with its
  full text on hover, as the design doc will say (Task 18).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `Desktop: a message between tabs says which tab it came from or went to`.

---

### Task 18: Desktop: the design doc and its gallery

Depends on 16 (the switch's copy the doc names) and 17 (the mark).

**Files:**
- Modify: `desktop/design/desktop-design-system.md` (Show Agent Messages rows: the `· from <tab>` / `· to <tab>` mark;
  the tab strip's note on where Agent Messages' switch is: `Settings ▸ Experimental ▸ Agent Messages`),
  `desktop/test/elements_gallery_test.dart` (the `agent-messages` section gains a third row, from `lead` to `builder`
  marked `from app`), `desktop/test/goldens/elements/agent-messages-light.png`, `agent-messages-dark.png`

No behavior change: one commit. Regenerate with `cd desktop && flutter test --update-goldens test/elements_gallery_test.dart`,
then run it without the flag → PASS. Commit `Desktop: the design doc and gallery show a message between tabs`.

---

### Task 19: Help, usage and docs copy

**Files:**
- Modify: `cli/src/cli.ts` (the `harness send` and `harness keys` lines: no `C-c`, "a harness of your account"),
  `cli/src/messages/command.ts` (`SEND_USAGE`: harnesses of your account, by name, `Name-xxxx`),
  `cli/src/agentClient/commands.ts` (the four "if you lead its tab" / "in a team tab its leader" lines: "a harness that
  leads a tab"), `cli/src/messages/replyLocal.ts` (the same line), `cli/README.md`, `plugins/harness/skills/harness/SKILL.md`,
  `docs/design/2026-10-10-agent-messages.md` (who may message whom, names, the keys section: who may, no `C-c`, the
  target computer's checks, older computers)
- Test: only the specs that assert those strings (`command.spec.ts`, `commands.spec.ts`), updated to the new copy

No behavior change: one commit, draft copy checked by the final review. `docs/joining.md` is not touched (the spec:
guidance is not this item). Commit `Docs: Agent Messages and harness keys across the account`.

---

### Task 20: End to end: two computers, two tabs

**Files:**
- Create: `cli/e2e/agentMessagesAccount.e2e.ts`
- Modify: `cli/e2e/agentKeys.e2e.ts` (`C-c` now refused; the new refusal lines)
- Modify only if B refuses A's requests for want of a machine id: `cli/e2e/harness/fleet.ts`, so each computer pins the
  other as `kind: 'machine'` with its machine id, as `harness link connect` does

**Interfaces:** `startFleet`, `FakeBackend.agentMessages` with two tabs: `app` on A (`lead`, its leader; `other`) and
`web` on B (`builder`; `pm`, its leader); fake engines; `harness <verb>` run in a pane as `agentKeys.e2e.ts` does. A
name is `${title}-${id.slice(0, 4)}`.

- [ ] **Step 1: Write the tests** (`until()` for every wait, no sleeps):
  - `harness send alone lists both tabs, its own first` (from `lead`).
  - `a message across tabs and computers is delivered once and logged under both ends' tabs`: `lead` sends to
    `builder-xxxx`; B's builder gets it with `from tab "app"`; A's `app` row `to web`, B's `web` row `from app`.
  - `show by name reads the builder on the other computer` → `builder on <B's name>: …`.
  - `a leader presses a digit into a harness that leads no tab in another tab`: `!permit echo keyed`, `harness keys
    builder-xxxx 1` → `sent`; the command runs on B.
  - `refusals press nothing`: from `other` → `Only a harness that leads a tab presses keys.`; `lead` into `pm` →
    `pm-xxxx leads a tab: ask the person.`; `C-c` → the key list line; B's composer unchanged after each.
- [ ] **Step 2: Show it red:** the new file on the base commit (`8c14b4d98`),
  `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/agentMessagesAccount.e2e.ts` → the first send fails.
- [ ] **Step 3: Run green** on the branch head with Tasks 12-14 in, both files.
- [ ] **Step 4: Commit** `E2E: Agent Messages across two computers and two tabs`.

---

## Verification

**1. Local gates and local checks** (from the main checkout):
- From the checkout, `python3 scripts/local-checks.py --list $(git diff --name-only main...HEAD)` (checked on this
  plan's paths, 2026-12-10): `{}` for every path but `cli/src/lib/productUsageContract.ts` and
  `cli/src/lib/serviceMetrics.ts`, which need `cli-core` (`npm run test:core` in `cli/`, macOS). Run
  `python3 scripts/local-checks.py --run` from a clean tree at the final head; its `cli-core` receipt goes in the PR
  body before that commit is pushed or the PR is marked ready (the PM's condition).
- Recorded in the PR: `npm run typecheck` and `npx vitest run src/architecture.spec.ts` in `cli/` (no core file added;
  `src/architecture.coreFiles.txt` unchanged); `npx vitest run src/lib/productUsage.test.ts` in `backend/` (Task 4).
- Desktop on the Mac: `make desktop-test ARGS="test/experimental_features_test.dart test/shared_tab_invites_test.dart
  test/agent_messages_test.dart test/agent_messages_view_test.dart test/elements_gallery_test.dart"`.

**2. End to end on this Mac and in PR CI:** `cd cli && npx vitest run --config vitest.e2e.config.ts
e2e/agentMessagesAccount.e2e.ts e2e/agentKeys.e2e.ts` (the fleet: two real daemons, one fake backend, the fake relay,
fake engines). PR CI's `linux-e2e` runs both, as the PR adds and changes them. Then one **Actions → CLI end to end →
Run workflow** on the branch: Agent Messages' other files (`agentMessages.e2e.ts`, `agentFiles.e2e.ts`, the shared tabs'
two-account canary) run on code this changes.

**3. Two real computers, two tabs** (a tester, locally; this Mac and the Ubuntu VM, which the leader assigns):
- An isolated local backend from this branch (`backend/`, its own port, reachable from the VM) on a disposable MongoDB in
  Podman (replica set, `npx prisma db push`), one test user, a computer session for each machine; no real account, no
  production ([isolated end-to-end testing](../development.md#isolated-end-to-end-testing)).
- Isolated daemons from this branch's bundle on both, each with its own `ADAPTER_DATA_DIR`, `HARNESS_AUTH_DIR`,
  `ADAPTER_COMPUTER_ID_FILE`, port and `TMUX_TMPDIR`; signed in to the test user; linked; the fake engines as Claude
  Code and Codex. Tab `app` (leader `lead` on the Mac, `other`), tab `web` (`builder` and its leader `pm` on the VM).
- What a person sees: `harness send` alone in `lead` lists `app` then `web`; `harness send builder-xxxx "…"` arrives in
  the VM's builder headed `from tab "app"`; `harness show builder-xxxx` on the Mac reads it; `harness keys builder-xxxx 1`
  answers its `!permit` dialog; `lead` into `pm` and from `other` are refused with their lines, the screen unchanged;
  both daemons' logs carry codes and counts only (`[agent-keys]`, `[agent-messages] refused · …`, the directory's size).
- The relay's record on real pairings (Task 8): from `lead` on the Mac, `harness new --machine <VM> …` starts a harness
  on the VM, and `harness tell <it> -- …` reaches it (the VM recorded `started`, took the `tell`); the same from a
  harness on the VM into the Mac. Each daemon's log shows no `NOT_YOURS`.
- Desktop (a debug build on the Mac, `--dart-define=HARNESS_DAEMON_PORT=<isolated port>`): Settings ▸ Experimental shows
  `Agent Messages` with its line; turning it off makes `harness send` answer `MESSAGES_OFF` on both computers, on again
  works; Show Agent Messages for `web` shows the message `from app`, for `app` `to web`. Screenshots in the PR. A tester
  that cannot drive the app reports this part not run.

**4. An older computer:** the VM's daemon from the latest released CLI instead (the release's `cli.js`, the same
isolated home): `harness keys` into it → `Update Harness on <VM's name>.`, also with both in one tab; a send to it outside
a tab both share → the same line, nothing sent; a send inside one → delivered; `harness show <name>` → read.

**5. Windows** (the Windows VM, or the Windows test computer over SSH, whichever the leader assigns; one VM at a time):
this branch's CLI in a temporary Standard user's isolated home, its daemon on the pty host, signed in to the Mac's
isolated backend and linked to the Mac's isolated daemon. The Mac's `lead` presses `1`, `Enter`, `Esc` into a Windows
builder through ConPTY, `C-c` is refused; a send across tabs both ways; `show` by name both ways. PR CI's `windows-e2e`
runs `windows.yml`'s specs, selected by `cli/src/messages/command.ts`. No process starts in this change: no
window-flash recording, said in the PR.

**6. Two independent security reviews of the keys path** (on the final head, two fresh reviewers in find-only mode, each
without the other's report; each brief carries the spec and plan paths, not this plan's conclusions). Scope:
`keys.ts`, `keyPress.ts`, `keySend.ts`, `directory.ts` (account scope, leads), `logTabs.ts`, and in `service.ts` every
receiving path: `press`, `deliver`, `file_begin`/`file_chunk` from another computer, `started`, `handed`, `tell` from
another computer (`fromAsker`), and `keys`, `resolve` and `who`. Each checks: the sending computer only from `Asker.machine`;
leadership only from the account's own tabs, never another account's roster nor the request; a leader never into a
leader; `C-c` pressed nowhere, an older sender's included; an older computer refused; a command pressed once however
often it arrives; names that cannot pass for another (control and format characters, `<account>/` prefixes, id
prefixes); every list bounded. Both reports, and each finding's fix (red then green) or reason, go in the PR body.

**7. Numbers** (idle daemon work is a hot path): on a thin slice, a directory of 24 tabs × 64 panes on 10 computers with
20 harnesses here, time one note pass and one `harness send` alone, on the base and on the head, with a throwaway
script in the tester's scratchpad that drives `startAgentMessages` over `fakeCore`; and the daemon's idle CPU, unchanged
(no new timer). Numbers in the PR.

**8. What PR CI does not run, by area:** CLI coverage gates: `cli-core` for Task 4's two files (above); Desktop on macOS:
above; a guest against an owner (`npm run test:guest-real`): none, guest sharing is unchanged (a guest asker has no
`machine` and is refused, as today's owner check refuses it); VS Code, Harness Device, browser and OS workflows: none,
not touched.

**9. Before the merge:** the spec's Design header filled in (`Reviewed revision`, `Reviewer`) by the final reviewer.
**Release** (the PM's condition): the backend first, with the new contract names (`backend/src/types/productUsage.ts`),
deployed before any CLI that sends them; then the CLI; then Desktop. A backend without the names drops a CLI report
naming them (`health_cli_report_unknown_metric`), so the counts would be lost until it deploys. The PR body and its
release notes say this order.
