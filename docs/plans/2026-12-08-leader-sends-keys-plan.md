# The leader sends keys to a teammate's pane: implementation plan

> **For agentic workers:** execute with docs/joining.md phase 3 (a queue of tasks, each test-first: the red test
> committed, then the code). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the leader of a team tab presses keys (Enter, Esc, arrows, Tab, one digit, Ctrl-C) in a teammate's pane on
this computer or another of the person's own computers, with `harness keys <teammate> <key>...`.

**Architecture:** the core offers one door to every owner client of its local API, `agent_keys`: up to 16
`LEGACY_KEYS` keys pressed in order in one pane, one request at a time per pane, under the pane's write lock and the
control lease (`core/input.ts`). Agent Messages (edge host) owns everything else: the command (`harness keys`), the key
list and limits, the route (`harness send`'s E2EE relay to the owner's own machine), and on the receiving computer the
leader check, after which it calls `agent_keys` through its own computer's local API as the owner's tool. Each
command is an entry of its own kind in the tab's history and rides `messages_changed` to Desktop, which marks the
teammate's pane `⌨ <leader>`. The sending computer counts each command through Agent Messages' core link (`count`, the
door every service counts by), part of the same input exception.

**Tech stack:** TypeScript (CLI daemon, Agent Messages, backend vocabulary), Flutter (Desktop mark and log), vitest,
flutter_test.

**Spec:** [docs/plans/2026-12-08-leader-sends-keys-design.md](2026-12-08-leader-sends-keys-design.md). GitHub issue #4886.
Prior art: `git show 4a9f32e1f2` (`core/terminals/panes.ts`: per-pane queue under `deviceInput.legacyWrite`), removed by
`00a2f66fbd`; `git show 218f482b44` (the Swarm's key list and "changed, ask again").

## Global constraints

- Keys, as the spec lists them: `Enter`, `Esc`, `Up`, `Down`, `Left`, `Right`, `Tab`, `0`-`9`, `C-c`, read in any case
  (`enter`, `ESC`, `c-C`) and named as listed (PM, 2026-12-08). At most 16 keys in one command, at most one digit,
  pressed in order. Anything else is refused before any key is pressed.
- `harness keys` runs without a permission question, as `harness send` does (PM, 2026-12-08; Task 11).
- "The same harness" (the `changed, ask again` check) is the same agent id running the same engine (PM, 2026-12-08):
  a "Change agent" to another engine is a change; a restart of the same engine is not.
- At most 60 keys a minute per sender.
- Only the tab's leader, to a member of the same tab, checked on the computer that holds the teammate's pane, from its
  own Agent Messages directory. No screen is read before a key is pressed: the code limits keys, never dialogs.
- Only the person's own computers, by `harness send`'s path (the paired E2EE relay). A tab another account shares, and
  a computer shared with this one (a guest), are refused.
- The person's own tab shared with another account (PM, 2026-12-08): keys pass only when the leader and the teammate
  are both the person's own harnesses (panes with no `accountId`, on the person's own machines). Another account's
  harness is never a teammate for keys (`FOREIGN_TAB`), and a leader of another account (the tab setting naming a
  member's harness) never counts as the leader (`NOT_LEADER`). A tab another account owns (`tab.id ===
  tab.sharedTabId`, messages/sharedDirectory.ts) never counts.
- Refusal copy, verbatim from the spec (section 9): `not the tab's leader`, `<teammate> is not in this tab`,
  `<teammate> is on a computer shared with you, not yours`, `<key> is not a key harness keys sends: Enter, Esc, Up, Down,
  Left, Right, Tab, 0-9, C-c`, `one digit per command`, `at most 16 keys`, `60 keys a minute: try again in <n> s`,
  `<teammate>'s Harness is too old for keys`, `<teammate> changed, ask again`, `<teammate>'s computer is offline`.
  Success prints `sent`.
- Copy the spec does not give is the plan's draft (PM, 2026-12-08): the six new refusal lines (Task 4), the help and
  usage lines (Task 10), the "only the person answers" rewrites (Tasks 12, 13). Implementers use it as written; the
  final review checks it.
- Desktop: `⌨ <leader>` in the teammate's pane header for about 5 seconds; Show Agent Messages: time, from → to,
  `keys: Enter` (or `keys: 2 Enter`), and `sent` or the refusal.
- Logs: one line per command with the tab, the count of keys and their kinds, and the result; no content, no names, no
  ids of people. Measures: counts of commands sent and refused, by reason, counted once per command on the sending
  computer, through the door every service counts by (`core/agentQueries.ts` `count`, `lib/serviceMetrics.ts`
  `SERVICE_METRICS`); the receiving computer counts nothing.
- History: key entries live in the tab's Agent Messages history (at most 2,000 per tab, oldest dropped).
- The core: two changes, both under the input exception (the repo owner, 2026-12-08, option (a2); PM, 2026-12-08): the
  key door (`core/input.ts`, Tasks 1-2) and Agent Messages' count (`core/messagesLink.ts` answers `count`, Task 6). No
  file joins the core's process (`src/architecture.coreFiles.txt` unchanged); the exception, both changes named, is
  recorded in `docs/design/2026-11-12-core-audit.md` section 5 in this pull request (Task 3); the PR says why every
  session needs the door; `npm run test:core` is green with 100% per file.
- No idle cost: no new timer, poll or watch anywhere; the rate counter prunes on use.
- Every list bounded: 16 keys per request, 8 requests waiting per pane in the core door, the dedupe set and the rate
  counter pruned by time.
- A command that arrives twice is pressed once (the receiving computer dedupes by the command's id).
- Desktop: the design doc and its gallery change in this PR; a Flutter test clicks through the mark as a person does.
- Platforms: macOS, Linux, Windows (ConPTY through the pty host). English in code, docs and GitHub.
- Release order once merged: backend first (the measures' names), then CLI, then Desktop. A backend that does not
  know the names keeps a CLI report without them (`health_cli_report_unknown_metric`), so the keys' counts would be
  lost until it deploys.

## Review Focus

1. **A held message's Enter while Harness holds the composer.** An Agent Messages delivery typed into the box whose
   Enter was withheld must still take the leader's `Enter`: the door waits only for a Device write on the pane
   (`legacyWrite`), never for the session input queue. Test: Task 1 "waits for a Device write, then presses"; Task 17
   "a held message's Enter".
2. **A retried press after a lost relay answer.** The sender's relay ask times out after the keys went in, then the
   same command arrives again: pressed once, answered with the first result. Test: Task 7 "presses once for a command
   that arrives twice".
3. **A leader just changed in the tab setting.** The receiving computer reads its directory fresh (within 2 s) before
   the leader check, so a harness demoted seconds ago is refused. Test: Task 7 "reads the directory fresh before
   judging the leader".
4. **Two teammates with the same name, or a name that is a prefix of two.** Resolved exactly as `harness send` resolves
   it, ambiguous refused with send's words. Test: Task 9 "names a teammate as harness send does".
5. **A pane that changes mid-command.** A key the terminal refuses stops the command there: the rest are not pressed,
   the answer says which key, the history says it failed. Test: Task 1 "stops at the first key the terminal does not
   take"; Task 7 "maps the door's answers".

---

## Tasks

Dependencies (no waves; a task is ready when the ones it names are done):

| Task | Depends on | Effort |
|---|---|---|
| 1 Core key door | none | xhigh |
| 2 Local API case, relay seal, wiring | 1 | high |
| 3 Core audit exception, core AGENTS | none | medium |
| 4 Agent Messages key rules (`keys.ts`) | none | high |
| 5 Key entries in model and store | 4 | high |
| 6 Measure names and Agent Messages' count (core link) | none | high |
| 7 Receiving computer (`keyPress.ts`) | 4 | xhigh |
| 8 Sending computer (`keySend.ts`) | 4, 6 | xhigh |
| 9 Agent Messages wiring (`service.ts`) | 5, 7, 8 | xhigh |
| 10 `harness keys` command | 4 | high |
| 11 Allow `harness keys` without a permission question | none | medium |
| 12 "Only the person answers" texts | none | medium |
| 13 Docs: joining.md and the design docs | none | medium |
| 14 Desktop: key entries and the `⌨` mark | none | high |
| 15 Desktop: the log row | 14 | medium |
| 16 Desktop: design doc and gallery | 14 | medium |
| 17 End to end, two machines | 2, 9, 10 | high |

Longest chain: 4 → 7 → 9 → 17 (also 4 → 5 → 9, 4 → 8 → 9).

---

### Task 1: The core's key door (`core/input.ts`)

**Files:**
- Modify: `cli/src/core/input.ts`
- Test: `cli/src/core/input.spec.ts` (new `describe('keys a client presses (agent_keys)')`)

**Interfaces:**
- Consumes: `terminalLogicalKey` (`lib/terminalBackendCoordinator.ts`), `TerminalActionResult` (`lib/terminalTypes.ts`),
  `RegisteredSession`, `sid` (`lib/log.ts`).
- Produces:
  ```ts
  export const KEYS_PER_REQUEST = 16
  export const KEYS_WAITING_PER_PANE = 8
  export interface KeyRequestDeps {
    resolve(agentId: string): RegisteredSession | undefined          // registry.byAgent
    key(agentId: string, key: string): Promise<TerminalActionResult> // terminalControl.keyTerminalAction
    locked<T>(agentId: string, write: () => Promise<T>): Promise<T>  // deviceInput.legacyWrite
    log?(line: string): void
  }
  export function createKeyRequest(deps: KeyRequestDeps):
    (payload: Record<string, unknown>, answer: (result: Record<string, unknown>) => void) => void
  ```
  Answers: `{ ok: true }` | `{ error: 'INVALID_REQUEST' }` | `{ error: 'AGENT_NOT_FOUND' }` | `{ error: 'PANE_BUSY' }` |
  `{ error: 'KEY_NOT_TAKEN', key: string, pressed: number }`. Payload: `{ agentId: string, keys: string[] }`, keys by
  their `LEGACY_KEYS` (tmux) names (`Enter`, `Escape`, `C-c`, `2`).

- [ ] **Step 1: Write the failing tests** (fakes as the prior art's `panes.spec.ts` built them: `key` records
  `key:<name>`, `locked` records the agent id):
  - `presses each key in order under one write lock and answers ok`: `{ agentId: 'h1', keys: ['Down', 'Enter'] }` →
    answer `{ ok: true }`, writes `['key:Down', 'key:Enter']`, `lockedFor` `['h1']`.
  - `refuses anything but 1 to 16 LEGACY_KEYS names, before any key`: keys `[]`, 17 × `Down`, `['Enter', 'x']`,
    `['enter']`, `'Enter'` (not an array), agentId `'../x'` → each `{ error: 'INVALID_REQUEST' }`, no write.
  - `answers AGENT_NOT_FOUND for an agent gone by its turn`: `resolve` returns the session, then `undefined` inside the
    lock → `{ error: 'AGENT_NOT_FOUND' }`, no write.
  - `stops at the first key the terminal does not take`: keys `['Enter', 'Up', 'Enter']`, `Up` fails →
    `{ error: 'KEY_NOT_TAKEN', key: 'Up', pressed: 1 }`, writes `['key:Enter', 'key:Up']`.
  - `one request at a time per pane`: the first request's first key waits on a gate; a second request on `h1` presses
    nothing until the gate opens, then all of the first's keys land before the second's; a request on `h2` is not held.
  - `refuses a ninth request waiting on one pane`: eight held on a gate, the ninth → `{ error: 'PANE_BUSY' }` at once.
  - `waits for a Device write on the pane, then presses (never interleaves)`: `locked` is a real
    `AutonomousDeviceInput.legacyWrite` (as `panes.spec.ts`'s `realPane` built it) whose writer a Device write holds;
    no key lands until it is released, then both do.
  - `logs a count, never a key or an agent id in full`: the log line matches `/^\[keys\] \S{1,8} 2 keys · ok$/`.
- [ ] **Step 2: Run, see them fail**: `cd cli && npx vitest run src/core/input.spec.ts -t "agent_keys"` → FAIL,
  `createKeyRequest` is not exported.
- [ ] **Step 3: Implement `createKeyRequest`** in `core/input.ts`. Validation: agentId `/^[A-Za-z0-9_-]{1,160}$/`;
  keys an array of 1 to `KEYS_PER_REQUEST` strings, each with `terminalLogicalKey(key) !== null`. A per-pane queue as
  the prior art's `inTurn` (a `tails` map, an entry deleted when its tail settles) plus a waiting count per pane
  (`> KEYS_WAITING_PER_PANE` → `PANE_BUSY`). In its turn: `locked(agentId, ...)`, `resolve` again, then each key through
  `key()`; stop at the first result whose `state !== 'succeeded'`. A comment says why the door is in the core (the
  audit's exception, Task 3) and why one lock holds the whole request.
- [ ] **Step 4: Run, see them pass**, then `npx vitest run src/architecture.spec.ts` (no new core file).
- [ ] **Step 5: Commit** (red test commit, then code commit): `Core: one door for a client to press keys in a pane (agent_keys)`.

### Task 2: `agent_keys` on the local API, sealed over the relay, wired (`backendSocket.ts`, `applicationFrames.ts`, `main.ts`)

**Files:**
- Modify: `cli/src/backendSocket.ts` (a `keysProvider` slot beside `inputAckProvider`; a `case 'agent_keys'` beside
  `input_ack`)
- Modify: `cli/src/lib/e2ee/applicationFrames.ts` (`'agent_keys'` in `MACHINE_REQUESTS`)
- Modify: `cli/src/core/main.ts` (one wiring line beside `backend.inputAckProvider`)
- Test: `cli/src/backendSocket.agentKeys.spec.ts` (new; fixtures as `backendSocket.historyOrder.spec.ts` and
  `backendSocket.guest.spec.ts` build them)
- Test: `cli/src/lib/e2ee/applicationFrames.spec.ts`

**Interfaces:**
- Consumes: Task 1's `createKeyRequest`.
- Produces: the request `agent_keys` `{ agentId, keys }` → `agent_keys_result` with Task 1's answers, plus
  `{ error: 'OWNER_REQUIRED' }` for a non-owner and `{ error: 'UNSUPPORTED' }` with no provider. Owner = a process on
  this computer, or the owner's own paired app (`role === 'web'`, no guest).

- [ ] **Step 1: Write the failing tests**:
  - `a local client's agent_keys reaches the provider and gets its answer`: provider answers `{ ok: true }` → reply
    `agent_keys_result` `{ requestId, ok: true }`.
  - `the owner's paired app may press keys; a device or an observer may not`: relayed `web` owner → provider called;
    `device` role → `{ error: 'OWNER_REQUIRED' }`, provider not called.
  - `a guest is refused before anything answers`: relayed guest session → `{ error: 'GUEST_NOT_ALLOWED' }` (default-deny,
    `core/guestPolicy.ts` unchanged), provider not called.
  - `no provider: UNSUPPORTED`.
  - applicationFrames: `agent_keys is always sealed, and so is its result`: `encryptDownFrame('agent_keys')` and
    `encryptRpcResult('agent_keys_result')` are true.
- [ ] **Step 2: Run, see them fail**: `cd cli && npx vitest run src/backendSocket.agentKeys.spec.ts src/lib/e2ee/applicationFrames.spec.ts`.
- [ ] **Step 3: Implement.** The case is dispatch only (cli/AGENTS.md rule 1): owner check, then
  `this.keysProvider ? this.keysProvider(payload, answer) : answer({ error: 'UNSUPPORTED' })`. In `main.ts`:
  `backend.keysProvider = createKeyRequest({ resolve: (id) => registry.byAgent(id), key: (id, k) =>
  terminalControl.keyTerminalAction(id, k), locked: (id, write) => deviceInput.legacyWrite(id, write) })`, after
  `deviceInput` exists. Comment on `MACHINE_REQUESTS`: the agent and its keys are the owner's, never the relay's to read.
- [ ] **Step 4: Run, see them pass**; `npm run typecheck`.
- [ ] **Step 5: Commit**: `Local API: agent_keys for the owner, sealed over the relay`.

### Task 3: The core audit's exception, and the core's own map (docs only)

**Files:**
- Modify: `docs/design/2026-11-12-core-audit.md` (section 5, a paragraph after the table's notes)
- Modify: `cli/src/core/AGENTS.md` (the `input.ts` line; the `messagesLink.ts` line)

No failing test (docs); one commit.

- [ ] **Step 1: Write the paragraph** in section 5: "An exception, for input (the repo owner, 2026-12-08, option (a2))."
  What: `agent_keys` (`core/input.ts` `createKeyRequest`), up to 16 of `LEGACY_KEYS`' keys pressed in order in one
  agent's pane, one request at a time per pane, under its write lock and the control lease, for the owner alone (a
  process here, or the owner's paired app, sealed). Why: a key is input, the core's own work; the door answers every
  client of the local API, not a list of services, unlike `core/terminals/panes.ts`; Agent Messages is its first and
  only client today. Part of the same exception (PM, 2026-12-08): `core/messagesLink.ts` answers `count`, so Agent
  Messages counts its key commands (AGENTS.md: a new path emits its measures); it is the check every other service's
  count already gets (`core/agentQueries.ts` `count`, names only from `lib/serviceMetrics.ts` `SERVICE_METRICS`), and
  adds no name of its own to the core. What stays out: who may press which keys in a team tab is Agent Messages' (the
  spec). No file joins the core's process.
- [ ] **Step 2: In `cli/src/core/AGENTS.md`**, the `input.ts` line gains "and the keys a client presses
  (`agent_keys`, `createKeyRequest`)"; the `messagesLink.ts` line gains "and a product counter, as any service counts
  one (`count`, core/agentQueries.ts)".
- [ ] **Step 3: Commit**: `docs: the core's key door, an exception to the audit's rule 5`.

### Task 4: Agent Messages' key rules (`messages/keys.ts`)

**Files:**
- Create: `cli/src/messages/keys.ts`
- Test: `cli/src/messages/keys.spec.ts`

**Interfaces:**
- Consumes: `Sender`, `Recipient` (types, `messages/model.ts`); `terminalLogicalKey` (test only).
- Produces:
  ```ts
  export const KEY_NAMES = ['Enter', 'Esc', 'Up', 'Down', 'Left', 'Right', 'Tab',
    '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'C-c'] as const
  export type KeyName = typeof KEY_NAMES[number]
  export const KEYS_LIMITS = { perCommand: 16, digits: 1, perMinute: 60, windowMs: 60_000 } as const
  export type KeysCode = 'USAGE' | 'BAD_KEY' | 'ONE_DIGIT' | 'TOO_MANY_KEYS' | 'RATE_LIMITED' | 'NOT_LEADER'
    | 'NOT_IN_TAB' | 'NOT_YOURS' | 'FOREIGN_TAB' | 'TOO_OLD' | 'CHANGED' | 'OFFLINE' | 'UNCONFIRMED'
    | 'NOT_RUNNING' | 'KEY_NOT_TAKEN' | 'PANE_BUSY' | 'TEAMMATE_OFF' | 'DIRECTORY_UNAVAILABLE'
  export function checkKeys(raw: unknown): { keys: KeyName[] } | { code: 'USAGE' | 'BAD_KEY' | 'ONE_DIGIT' | 'TOO_MANY_KEYS'; key?: string }
  export function terminalKey(key: KeyName): string          // the LEGACY_KEYS name: Esc → Escape, the rest as named
  export function keysRefusal(code: KeysCode, said: { name?: string; key?: string; retryIn?: number }): string
  export function keysLabel(keys: readonly KeyName[]): string // 'keys: 2 Enter'
  export function keysLogLine(side: 'sent' | 'pressed', tabId: string, keys: readonly KeyName[], result: 'ok' | KeysCode | string): string
  export class KeyRate {                                      // per sender, pruned on use
    wait(sender: string, count: number, now: number): number // 0 = room; else whole seconds until room
    take(sender: string, count: number, now: number): void
  }
  export interface KeyPressRequest { id: string; from: Sender; to: Recipient; keys: KeyName[]; engine?: string }
  export type KeyPressResult = { state: 'sent' } | { error: KeysCode; key?: string }
  export function parseKeyPress(payload: Record<string, unknown>): KeyPressRequest | null
  export interface KeysEntry { id: string; tabId: string; from: Sender; to: Recipient; keys: KeyName[]; at: number }
  ```

- [ ] **Step 1: Write the failing tests**:
  - `takes the listed keys in any case and names them as listed`: `checkKeys(['enter', 'ESC', 'c-C', 'tAb', '2'])` →
    `{ keys: ['Enter', 'Esc', 'C-c', 'Tab', '2'] }`; `checkKeys(['ENTERR'])` → `{ code: 'BAD_KEY', key: 'ENTERR' }`
    (the refusal names the key as typed).
  - `refuses a key not listed, naming it`: `['Enter', 'Space']` → `{ code: 'BAD_KEY', key: 'Space' }`;
    `keysRefusal('BAD_KEY', { key: 'Space' })` ===
    `'Space is not a key harness keys sends: Enter, Esc, Up, Down, Left, Right, Tab, 0-9, C-c'`.
  - `one digit, at most 16, at least one`: `['1', '2']` → `ONE_DIGIT`; 17 × `Down` → `TOO_MANY_KEYS`; 16 × `Down` →
    keys; `[]` and a non-array → `USAGE`.
  - `every listed key is a key the core's door takes`: for each of `KEY_NAMES`,
    `terminalLogicalKey(terminalKey(k)) !== null`; `terminalKey('Esc') === 'Escape'`.
  - `the spec's words, and the new ones`: a table of `keysRefusal` for every code with name `api`, e.g.
    `NOT_LEADER` → `not the tab's leader`, `NOT_IN_TAB` → `api is not in this tab`, `NOT_YOURS` →
    `api is on a computer shared with you, not yours`, `RATE_LIMITED` with `retryIn: 50` →
    `60 keys a minute: try again in 50 s`, `TOO_OLD` → `api's Harness is too old for keys`, `CHANGED` →
    `api changed, ask again`, `OFFLINE` → `api's computer is offline`; the plan's draft lines (the final review
    checks them):
    `FOREIGN_TAB` → `api is in another account's tab, not yours`, `NOT_RUNNING` → `api is not running`, `UNCONFIRMED` →
    `api's computer did not answer: read it with harness show before pressing again`, `KEY_NOT_TAKEN` with `key: 'Up'` →
    `api's terminal did not take Up` (without a key: `api's terminal did not take the keys`), `PANE_BUSY` →
    `api's pane is busy: try again`, `TEAMMATE_OFF` → `Agent Messages are off on api's computer`,
    `DIRECTORY_UNAVAILABLE` → `Harness could not read who is in which tab. Try again in a moment.`.
  - `60 keys a minute per sender, with the seconds to wait`: `take('lead', 48, t0)`; `wait('lead', 16, t0 + 10_000)`
    → `50`; `wait('lead', 12, t0 + 10_000)` → `0`; `wait('api', 16, t0 + 10_000)` → `0`; `wait('lead', 16, t0 + 60_000)` → `0`.
  - `labels and logs carry key names and counts only`: `keysLabel(['2', 'Enter'])` → `'keys: 2 Enter'`;
    `keysLogLine('sent', 't1', ['2', 'Enter'], 'ok')` → `'[agent-keys] tab t1 · 2 keys (digit, Enter) · sent'`;
    a refusal ends `· NOT_LEADER`.
  - `parses a press request field by field`: a good one round-trips; a `to.agentId` over 160 characters, a missing
    `from.engine`, a bad id (not `isMessageId`), keys that fail `checkKeys` → `null`.
- [ ] **Step 2: Run, see them fail**: `cd cli && npx vitest run src/messages/keys.spec.ts`.
- [ ] **Step 3: Implement** `keys.ts`, with no I/O. `parseKeyPress` checks `from` as `parseMessage` checks a sender
  (same lengths, engine and machine required) and `to` as a recipient.
- [ ] **Step 4: Run, see them pass.**
- [ ] **Step 5: Commit**: `Agent Messages: the keys harness keys sends, its limits and its words`.

### Task 5: Key entries in the history (`model.ts`, `store.ts`)

**Files:**
- Modify: `cli/src/messages/model.ts`, `cli/src/messages/store.ts`
- Test: `cli/src/messages/model.spec.ts`, `cli/src/messages/store.spec.ts`

**Interfaces:**
- Consumes: Task 4's `KEY_NAMES`, `KeyName`, `KeysEntry`.
- Produces: `Message.keys?: readonly KeyName[]` (a key command's entry: `text` is `''`, never delivered);
  `export function parseKeysEntry(value: unknown): Message | null`; `export function keysMessage(entry: KeysEntry): Message`.

- [ ] **Step 1: Write the failing tests**:
  - model: `reads a key command's entry`: `parseKeysEntry({ id, tabId, from, to: [api], keys: ['2', 'Enter'], at, text: '' })`
    → a `Message` with those keys and `text: ''`; two recipients, no keys, 17 keys or an unlisted key → `null`;
    `parseMessage` of the same entry → `null` (never a message to deliver).
  - store: `keeps key entries across a restart, and counts them in the tab's 2,000`: record `keysMessage(...)`, save,
    a new `MessageStore` on the folder reads it back; 2,001 entries in one tab keep the newest 2,000.
- [ ] **Step 2: Run, see them fail**: `cd cli && npx vitest run src/messages/model.spec.ts src/messages/store.spec.ts`.
- [ ] **Step 3: Implement.** `store.ts` `load`: `parseMessage(entry?.message) ?? parseKeysEntry(entry?.message)`.
- [ ] **Step 4: Run, see them pass.**
- [ ] **Step 5: Commit**: `Agent Messages: a key command is an entry of its own kind in the tab's history`.

### Task 6: Measure names, and Agent Messages' count through its core link (contract, backend copy, `serviceMetrics.ts`, `messagesLink.ts`, `messagesProcess.ts`)

How a service's count reaches the backend today: a service in its own process asks the core `count` with a metric
name (`services/agentBrowserProcess.ts` `count`); the core takes only a name in `lib/serviceMetrics.ts`
`SERVICE_METRICS` (`core/agentQueries.ts` `answerAgentQuery`) and hands it to `CoreApi.count`, the gateway's usage
counter, which reports it in the CLI's product usage report. The backend accepts only names in its byte-for-byte copy
of the contract (`backend/src/types/productUsage.ts`, which `backend/src/lib/productUsage.test.ts` compares with
`cli/src/lib/productUsageContract.ts`); a report with a name it does not know is kept without it. Agent Messages' link
answers only `MESSAGES_QUERIES` today, so it cannot count. This task gives it the same `count` every service has; the
core change is part of the input exception (Task 3 records it).

**Files:**
- Modify: `cli/src/lib/productUsageContract.ts` and `backend/src/types/productUsage.ts` (byte-identical)
- Modify: `cli/src/lib/serviceMetrics.ts` (`SERVICE_METRICS` gains `PRODUCT_USAGE_AGENT_KEYS_METRICS`; its header
  comment names Agent Messages' counters)
- Modify: `cli/src/core/messagesLink.ts` (`case 'count'`), `cli/src/core/api.ts` (`'count'` in `MESSAGES_QUERIES`, and
  its doc comment)
- Modify: `cli/src/services/messagesProcess.ts` (`count` on the api it builds, asked of the core)
- Test: `cli/src/core/messagesLink.spec.ts`, `cli/src/core/agentQueries.spec.ts`,
  `cli/src/services/messagesProcess.spec.ts`, `backend/src/lib/productUsage.test.ts` (unchanged; it must stay green)

**Interfaces:**
- Produces:
  ```ts
  // lib/productUsageContract.ts (and the backend copy)
  export const AGENT_KEYS_REFUSALS = ['usage', 'bad_key', 'digits', 'too_many', 'rate', 'not_leader', 'not_in_tab',
    'not_yours', 'too_old', 'changed', 'offline', 'unconfirmed', 'not_running', 'not_taken', 'off', 'other'] as const
  export const PRODUCT_USAGE_AGENT_KEYS_METRICS = ['agent_keys_sent',
    ...AGENT_KEYS_REFUSALS.map(reason => `agent_keys_refused_${reason}` as const)] as const
  ```
  spread into `PRODUCT_USAGE_METRICS` after `PRODUCT_USAGE_AGENT_BROWSER_METRICS`.
  `messagesLink.answer('count', payload)` returns `answerAgentQuery(core, 'count', payload)` (`{ ok: true }`, or
  `{ error: 'INVALID_REQUEST' }` for a name not in `SERVICE_METRICS`); the link's `core` Pick gains `'count' | 'usage'`
  (the Pick `answerAgentQuery` takes). In Agent Messages' process, `api.count(metric)` is
  `void ask('count', { metric }).catch(() => {})`, as `agentBrowserProcess.ts` does; in the core's own process
  (`HARNESSD_SERVICES=none`) `startAgentMessages` gets `coreApi.count` directly.

- [ ] **Step 1: Write the failing tests**:
  - messagesLink: `counts a counter a service may count, and no other`: `answer('count', { metric: 'agent_keys_sent' })`
    and `{ metric: 'agent_keys_refused_not_leader' }` → `{ ok: true }`, `core.count` called with each;
    `{ metric: 'hachi_person_turn_days' }`, `{ metric: 'not_a_metric' }` and `{ metric: 7 }` →
    `{ error: 'INVALID_REQUEST' }`, not counted. The `MESSAGES_QUERIES` list test (line ~142) gains `'count'`.
  - agentQueries: the existing `hands on one of the counters a service may count` test gains
    `agent_keys_refused_rate` → `{ ok: true }`.
  - messagesProcess: `hands a key command's count to the core, and loses it quietly when not connected`: `api().count
    ('agent_keys_sent')` → the fake core's `asked` holds `['count', { metric: 'agent_keys_sent' }]`; with no core
    connected it does not throw.
- [ ] **Step 2: Run, see them fail**: `cd cli && npx vitest run src/core/messagesLink.spec.ts src/core/agentQueries.spec.ts src/services/messagesProcess.spec.ts`.
- [ ] **Step 3: Implement**; then copy the contract file to the backend byte for byte
  (`cp cli/src/lib/productUsageContract.ts backend/src/types/productUsage.ts`).
- [ ] **Step 4: Run, see them pass**, and `cd backend && npm test -- src/lib/productUsage.test.ts` (the byte-for-byte
  check), `cd cli && npx vitest run src/lib/productUsage src/architecture.spec.ts` (no new core file).
- [ ] **Step 5: Commit**: `Measures: harness keys sent and refused, by reason, counted through Agent Messages' core link`.

### Task 7: The receiving computer (`messages/keyPress.ts`)

**Files:**
- Create: `cli/src/messages/keyPress.ts`
- Test: `cli/src/messages/keyPress.spec.ts`

**Interfaces:**
- Consumes: Task 4's `KeyPressRequest`, `KeyPressResult`, `KeysEntry`, `terminalKey`, `keysLogLine`, `keysRefusal`;
  `Directory`, `DirectoryTab` (`messages/directory.ts`); `openDaemon`, `Where` (`agentClient/daemon.ts`).
- Produces:
  ```ts
  export interface KeyPressDeps {
    self(): string
    on(): boolean                                        // Agent Messages on here
    refresh(): Promise<Directory | null>                 // directory.refresh(): fresh within 2 s
    ownMachine(machineId: string): boolean
    live(agentId: string): { engine: string; name: string } | null // registered, active, its terminal there
    door(agentId: string, keys: string[]): Promise<Record<string, unknown>> // agent_keys' answer
    recorded(id: string): KeyPressResult | null          // a command already pressed here, by its status
    record(entry: KeysEntry, result: KeyPressResult, reason?: string): void
    log(line: string): void
    now(): number
  }
  export function createKeyPress(deps: KeyPressDeps): (request: KeyPressRequest) => Promise<KeyPressResult>
  export function localDoor(where: Where, open?: typeof openDaemon): (agentId: string, keys: string[]) => Promise<Record<string, unknown>>
  ```
  Checks in this order, each answering one code and pressing nothing: a command already recorded or in flight under
  its id → that result (an in-flight map, entry deleted when it settles); `to.machineId !== self()` or
  `!ownMachine(from.machineId)` → `NOT_YOURS`; `!on()` → `TEAMMATE_OFF`; `refresh()` null → `DIRECTORY_UNAVAILABLE`;
  no tab of this account's own lists both as the person's own harnesses (a tab another account owns, `tab.id ===
  tab.sharedTabId`, never counts; in the person's own tab shared with another account, a pane with an `accountId` is
  never `from` or `to`) → `NOT_IN_TAB`; none of those tabs has a `leader` equal to `from` and listed among its panes
  with no `accountId` (a leader of another account, which the tab setting may name in a shared tab, never counts) →
  `NOT_LEADER`; `live(to.agentId)` null → `NOT_RUNNING`; `engine` given and not the live one → `CHANGED` (the same
  harness is the same agent id running the same engine; a restart of the same engine under the same id passes);
  then `door(to.agentId, keys.map(terminalKey))`: `{ ok: true }` → `sent`;
  `UNSUPPORTED` → `TOO_OLD`; `AGENT_NOT_FOUND` → `NOT_RUNNING`; `KEY_NOT_TAKEN` → `KEY_NOT_TAKEN` with its key;
  `PANE_BUSY` → `PANE_BUSY`; anything else or a throw → `KEY_NOT_TAKEN`. Once a tab is known every outcome is recorded
  (its first such tab) and logged; before it, only logged. `localDoor` opens this computer's local API as a tool,
  requests `agent_keys` `{ agentId, keys }` with 10 s, closes, and turns a thrown `AgentClientError` into
  `{ error: code }`.

- [ ] **Step 1: Write the failing tests** (a directory with tab `app` whose leader is `lead@m1`, panes `lead@m1`,
  `api@m1`, `phone@m2`, and a shared tab another account owns listing `lead@m1` and `api@m1` with no leader):
  - `presses for the tab's leader into a teammate in the tab, and records sent`: door called with
    `('api', ['2', 'Enter'])`; result `{ state: 'sent' }`; `record` called with tab `app`.
  - `refuses a sender that is not the tab's leader`: `from` `phone@m2` → `NOT_LEADER`, door not called, recorded failed
    with reason `not the tab's leader`.
  - `refuses when only a tab another account shares lists both`: → `NOT_IN_TAB`, nothing recorded.
  - `in the person's own tab shared with another account, presses only between the person's own harnesses`: tab `app`
    gains `sharedTabId` (≠ its id) and a pane `bob@mB` with `accountId: 'u-bob'`: `lead@m1` → `api@m1` is `sent`;
    the same tab whose `leader` is `bob@mB` → `NOT_LEADER` for `lead@m1`, door not called; a request whose `from` is
    `bob@mB` → `NOT_YOURS` (`mB` is not this account's machine).
  - `refuses a leader on a machine not this account's, and a teammate on another machine` → `NOT_YOURS`.
  - `refuses with Agent Messages off here, or the tabs unreadable` → `TEAMMATE_OFF`, `DIRECTORY_UNAVAILABLE`.
  - `refuses a teammate not running, or now another engine than the one named` → `NOT_RUNNING`; `live('api')` engine
    `codex` with `engine: 'claude'` → `CHANGED`, door not called.
  - `presses for the same agent id running the same engine`: `live('api')` engine `claude` (a restart) with
    `engine: 'claude'` → `sent`; a request with no `engine` (not known to the sender) → `sent`.
  - `reads the directory fresh before judging the leader` (Review Focus 3): `refresh` resolves a directory whose leader
    is now `api@m1` → `NOT_LEADER`; `refresh` was awaited before `door`.
  - `presses once for a command that arrives twice` (Review Focus 2): two calls with the same id at once, and a third
    after → door called once, all three answer `{ state: 'sent' }`; `recorded(id)` returning a failure answers it.
  - `maps the door's answers` (Review Focus 5): each mapping above, and a thrown error.
  - `logs one line per command, with no name or id`: a log line equals `keysLogLine('pressed', 'app', ['2', 'Enter'], 'ok')`.
  - `localDoor asks agent_keys as the owner's tool`: a fake `open` returns a `Daemon` whose `request` records
    `('agent_keys', { agentId: 'api', keys: ['Escape'] }, 10_000)`; `close` called; a thrown
    `AgentClientError('DAEMON_UNREACHABLE', ...)` → `{ error: 'DAEMON_UNREACHABLE' }`.
- [ ] **Step 2: Run, see them fail**: `cd cli && npx vitest run src/messages/keyPress.spec.ts`.
- [ ] **Step 3: Implement** `keyPress.ts`.
- [ ] **Step 4: Run, see them pass.**
- [ ] **Step 5: Commit**: `Agent Messages: the teammate's computer checks the leader and presses the keys`.

### Task 8: The sending computer (`messages/keySend.ts`)

**Files:**
- Create: `cli/src/messages/keySend.ts`
- Test: `cli/src/messages/keySend.spec.ts`

**Interfaces:**
- Consumes: Task 4 (all), Task 6's `PRODUCT_USAGE_AGENT_KEYS_METRICS`, `ProductUsageMetric`; `MessageError`,
  `RefusedError` (`messages/rpc.ts`); `Member`, `DirectoryTab`.
- Produces:
  ```ts
  export interface Mate { member: Member; name: string; engine: string; known: boolean }
  export interface KeySendDeps {
    self(): string
    sender(pane: string): RegisteredSession | null      // the pane's harness, as send finds it
    on(): boolean
    offText: string                                     // MESSAGES_OFF_TEXT
    refresh(): Promise<Directory | null>
    mates(me: Member): Promise<Mate[]>                  // learnNames + distinct
    match(name: string, mates: Mate[]): Mate[]          // send's name matching (Task 9 factors it out)
    tabOf(me: Member, mate: Member): DirectoryTab | null // a tab of this account's own listing both; never one
                                                         // another account owns (tab.id === tab.sharedTabId)
    way(member: Member): 'here' | 'relay' | 'shared' | 'foreign' // foreign: a pane with an accountId
    pressHere(request: KeyPressRequest): Promise<KeyPressResult>
    ask(machineId: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> // rpc, 15 s
    rate: KeyRate
    record(entry: KeysEntry, result: KeyPressResult, reason?: string): void
    count(metric: ProductUsageMetric): void
    log(line: string): void
    now(): number
    newId(): string                                     // messageId()
    machine(): string                                   // this machine's name, for `from.machine`
  }
  export function metricOf(code: KeysCode | string): ProductUsageMetric
  export function createKeySend(deps: KeySendDeps): (payload: Record<string, unknown>) => Promise<{ id: string; state: 'sent' }>
  ```
  The returned function throws `MessageError(code, text)` for every refusal. Order: the pane → `NOT_A_HARNESS`
  (send's words); `!on()` → `MESSAGES_OFF` with `offText`; `checkKeys` → its code; `refresh()` null →
  `DIRECTORY_UNAVAILABLE`; `match` → none `NOT_IN_TAB`, several `AMBIGUOUS_RECIPIENT` (send's words); `way`:
  `shared` → `NOT_YOURS`, `foreign` → `FOREIGN_TAB`; `tabOf` null (only a tab another account owns lists both) →
  `FOREIGN_TAB`; `rate.wait` > 0 → `RATE_LIMITED` with `retryIn`; then
  `rate.take`, a new id, and `pressHere(request)` for `here` or `ask(machineId, { action: 'press', ...request })` for
  `relay`. A relay answer `{ state: 'sent' }` is sent; a `RefusedError` whose code is a `KeysCode` is that code;
  `UNKNOWN_ACTION` or `UNSUPPORTED` → `TOO_OLD`; `UNCONFIRMED` → `UNCONFIRMED`; `DAEMON_UNREACHABLE`, `NO_PEER_LINK`,
  `MACHINE_UNAVAILABLE`, `DISCONNECTED` and any other `machine_select_error` code → `OFFLINE`. Texts name the teammate
  by this computer's name for it (`keysRefusal`). `request.engine` is the mate's engine when `known`. For `relay` the
  entry is recorded here with `tabOf`'s tab (`here`: `pressHere` recorded it). Every command, sent or refused, counts
  `metricOf(code)` once (through `count`, Task 6's door) and logs `keysLogLine('sent', ...)` once. `metricOf`:
  `sent` → `agent_keys_sent`; `USAGE` → `usage`, `BAD_KEY` → `bad_key`, `ONE_DIGIT` → `digits`, `TOO_MANY_KEYS` →
  `too_many`, `RATE_LIMITED` → `rate`, `NOT_LEADER` → `not_leader`, `NOT_IN_TAB` → `not_in_tab`, `NOT_YOURS` and
  `FOREIGN_TAB` → `not_yours`, `TOO_OLD` → `too_old`, `CHANGED` → `changed`, `OFFLINE` → `offline`, `UNCONFIRMED` →
  `unconfirmed`, `NOT_RUNNING` → `not_running`, `KEY_NOT_TAKEN` and `PANE_BUSY` → `not_taken`, `TEAMMATE_OFF` and
  `MESSAGES_OFF` → `off`, any other (`DIRECTORY_UNAVAILABLE`, `NOT_A_HARNESS`, `AMBIGUOUS_RECIPIENT`) → `other`; each
  as `agent_keys_refused_<reason>`.

- [ ] **Step 1: Write the failing tests**:
  - `presses a teammate here`: `pressHere` called with `{ id, from: { machineId: 'm1', agentId: 'lead', name, engine,
    machine }, to: { machineId: 'm1', agentId: 'api', name: 'api' }, keys: ['2', 'Enter'], engine: 'claude' }`;
    returns `{ id, state: 'sent' }`; counted `agent_keys_sent`; nothing recorded here.
  - `asks another of the person's machines with press`: `ask('m2', { action: 'press', id, from, to, keys })`; answer
    `{ state: 'sent' }` → sent; recorded with the tab and `sent`.
  - `refuses before anything is sent`: unlisted key (text lists the keys), two digits, 17 keys, none → codes, counted
    `agent_keys_refused_bad_key`, `_digits`, `_too_many`, `_usage`; no `pressHere`, no `ask`, no `record`, no rate taken.
  - `refuses a teammate not the person's own`: `way` `shared` → `api is on a computer shared with you, not yours`;
    `foreign` → `api is in another account's tab, not yours`; counted `not_yours`; nothing sent, no rate taken.
  - `in the person's own tab shared with another account, presses the person's own teammate`: `tabOf` returns tab
    `app` with `sharedTabId` set, `way` `here` → `pressHere` called, sent; a mate `bob` there (`way` `foreign`) →
    `FOREIGN_TAB`; a mate listed only in a tab another account owns (`tabOf` null) → `FOREIGN_TAB`.
  - `names a teammate not in the tab with the spec's words`: no match → `zed is not in this tab`.
  - `60 keys a minute`: three commands of 16 sent, the fourth → `60 keys a minute: try again in 60 s` at the same
    clock, nothing sent.
  - `says what another machine said, in this computer's words`: `RefusedError('NOT_LEADER')` → `not the tab's leader`;
    `RefusedError('UNKNOWN_ACTION')` → `api's Harness is too old for keys`; `MessageError('NO_PEER_LINK')` and
    `MessageError('MACHINE_UNAVAILABLE')` → `api's computer is offline`; `MessageError('UNCONFIRMED')` → the
    `UNCONFIRMED` line; each recorded failed with that line and counted.
  - `every code counts a measure the contract names`: for each `KeysCode` and `NOT_A_HARNESS`, `MESSAGES_OFF`,
    `AMBIGUOUS_RECIPIENT`, `metricOf(code)` is in `PRODUCT_USAGE_AGENT_KEYS_METRICS`.
  - `Agent Messages off here` → `MESSAGES_OFF` with `offText`.
- [ ] **Step 2: Run, see them fail**: `cd cli && npx vitest run src/messages/keySend.spec.ts`.
- [ ] **Step 3: Implement** `keySend.ts`.
- [ ] **Step 4: Run, see them pass.**
- [ ] **Step 5: Commit**: `Agent Messages: the leader's computer checks and routes a key command`.

### Task 9: Agent Messages wiring (`messages/service.ts`)

**Files:**
- Modify: `cli/src/messages/service.ts`
- Test: `cli/src/messages/service.keys.spec.ts` (new; a setup like `service.spec.ts`'s `setup`, with `fakeCore`)

**Interfaces:**
- Consumes: Tasks 5, 7, 8.
- Produces: `MessagesOptions.pressKeys?: (agentId: string, keys: string[]) => Promise<Record<string, unknown>>`
  (default `localDoor(at(self()))`); the `agent_messages` actions `keys` (this computer only, like `send`) and
  `press` (another of the owner's machines only, like `deliver`); `function matchMates(name, mates)` factored out of
  `send` with no change to send's behaviour; `history` answers a key entry as `{ id, tabId, from, to, at, keys,
  statuses }` with no `text`; `recentFor` (what `harness send` alone lists) leaves key entries out; `tellWindows` adds
  `keys` to a key entry's `messages_changed` payload.

- [ ] **Step 1: Write the failing tests** (tab `app`, leader `lead@m1` by the tab setting, `api@m1`, `phone@m2`;
  `pressKeys` a spy answering `{ ok: true }`; a fake `rpc`):
  - `the leader presses keys in a teammate's pane here`: `agent_messages { action: 'keys', pane: '%1', to: 'api',
    keys: ['2', 'Enter'] }` as `OWNER_LOCAL` → `{ id, state: 'sent' }`; `pressKeys('api', ['2', 'Enter'])`; `history`
    lists `{ id, keys: ['2', 'Enter'], statuses: [{ state: 'delivered' }] }` and no `text` field; a window frame
    `messages_changed` with `keys: ['2', 'Enter']`; `fakeCore`'s `count` called once, with `agent_keys_sent`.
  - `a teammate that is not the leader is refused, nothing pressed`: from `%2` → `{ error: 'NOT_LEADER', detail:
    "not the tab's leader" }`; `pressKeys` not called.
  - `a teammate on another of the person's machines is asked over the relay`: to `phone` → `rpc` at `m2` with
    `{ action: 'press', id, from, to, keys }`; its answer `{ state: 'sent' }` → sent; its refusal `UNKNOWN_ACTION` →
    `phone's Harness is too old for keys`.
  - `press comes only from another of the owner's machines; keys only from this one`: `press` as `OWNER_LOCAL` →
    `REMOTE_ONLY`; `keys` as `OWNER_REMOTE` → `LOCAL_ONLY`; either as a non-owner → `OWNER_REQUIRED`.
  - `press from the relay presses for the leader on another machine`: a directory whose leader is `phone@m2`, `press`
    as `OWNER_REMOTE` from `phone@m2` to `api@m1` → `pressKeys` called, `{ state: 'sent' }`.
  - `names a teammate as harness send does` (Review Focus 4): two teammates titled `api` → the AMBIGUOUS words
    `harness send` uses; a prefix of one name → that one.
  - `harness send alone does not list key commands`: after a key command, `send` with no recipient and no text →
    `recent` holds no entry with `keys`.
  - `in the person's own tab shared with another account, keys reach only the person's own harnesses`: a roster this
    account owns (`sharedTabsFixtures.ts`, as `service.sharedTabs.spec.ts` builds one) shares tab `app` and lists
    Bob's `bob@mB`: `keys` to `api` → sent; to `bob` → `{ error: 'FOREIGN_TAB', detail: "bob is in another account's
    tab, not yours" }`, no `rpc`, counted `agent_keys_refused_not_yours`.
- [ ] **Step 2: Run, see them fail**: `cd cli && npx vitest run src/messages/service.keys.spec.ts`.
- [ ] **Step 3: Implement.** Build `createKeyPress` and `createKeySend` once in `startAgentMessages` from the
  closure's own pieces (`directory`, `localAgent` with `core.agents.terminalAvailable`, `ownMachine`, `foreign`,
  `learnNames` + `distinct`, `rpc(at(machineId), payload, 15_000)`, `store` + `tellWindows` + `saveQuietly` for
  `record`, `count: (metric) => core.count?.(metric)` (Task 6 gives Agent Messages' process `count`), `console.log`);
  `recorded(id)` reads `store.entry(id)`'s status for the recipient. Add
  `'keys'` to the local-only and `'press'` to the remote-only actions in the request gate.
- [ ] **Step 4: Run, see them pass**, and the existing `npx vitest run src/messages/` (send unchanged),
  `npx vitest run src/architecture.spec.ts`.
- [ ] **Step 5: Commit**: `Agent Messages: harness keys from the leader's pane to a teammate's, here or on another of the person's computers`.

### Task 10: The `harness keys` command

**Files:**
- Create: `cli/src/messages/keysCommand.ts`
- Test: `cli/src/messages/keysCommand.spec.ts`
- Modify: `cli/src/cli.ts` (a `case 'keys'` beside `case 'send'`; one usage line after `harness send`'s)
- Modify: `cli/src/agentClient/help.ts`, `cli/src/agentClient/help.spec.ts` (a line from `KEYS_USAGE`, as `sendLine`;
  and line 49, `When a harness needs the person, tell the person: only they answer it.`, becomes the draft
  `When a harness needs the person, tell the person: they answer it, or the tab's leader with harness keys.`; the
  final review checks it)
- Modify: `cli/README.md` (one example beside `harness send`'s)

**Interfaces:**
- Consumes: Task 4's `KEY_NAMES` list text; `sendPane`, `paneOwner` (`messages/command.ts`); `messagesRpc`.
- Produces:
  ```ts
  export const KEYS_USAGE: string   // first line: "harness keys — press keys in a teammate's pane, as the tab's leader"
  export interface KeysArgs { name: string; keys: string[]; json: boolean }
  export function parseKeysArgs(argv: readonly string[]): KeysArgs  // throws MessageError('USAGE', KEYS_USAGE)
  export async function keysCommand(argv: readonly string[], deps?: { rpc?: Rpc; pane?: string | undefined;
    owner?: typeof paneOwner; out?: (line: string) => void; err?: (line: string) => void }): Promise<number>
  ```
  Exit 0 printing `sent` (`--json`: the reply), 1 with the refusal's detail on stderr (`--json`:
  `{ error, detail }` on stdout), 2 for usage. Keys pass through as typed: the daemon checks them (Task 8), so every
  refusal is counted. `KEYS_USAGE` body (draft copy): `harness keys <teammate> <key> [<key>...]`; the key list, "in any
  case"; "at most 16, one digit"; "Only the tab's leader, on your own computers. Words go with harness send."; `--json`.

- [ ] **Step 1: Write the failing tests**:
  - `parses a teammate and its keys`: `['api', '2', 'Enter']` → `{ name: 'api', keys: ['2', 'Enter'], json: false }`;
    `['--json', 'api', 'Esc']`; `['api', 'enter']` keeps `'enter'` as typed (the daemon reads any case); `[]`,
    `['api']`, `['--help']` → `USAGE`.
  - `asks the pane's daemon and prints sent`: fake `rpc` receives `{ action: 'keys', pane: '%3', to: 'api', keys:
    ['2', 'Enter'] }` at the pane owner's port and data folder; `out('sent')`; exit 0.
  - `prints the refusal and exits 1`: `RefusedError('NOT_LEADER', "not the tab's leader")` → `err("not the tab's
    leader")`, exit 1; with `--json` → `{"error":"NOT_LEADER","detail":"not the tab's leader"}`.
  - `outside a harness pane`: no pane → `Run harness keys from a harness pane: it says who is sending.`, exit 1.
  - `a pty host pane on Windows`: `pane: 'p1:%3'` passes through as the pane.
  - help: `harness help agents lists harness keys, and says the tab's leader may answer with it` (the line-49 draft
    above).
- [ ] **Step 2: Run, see them fail**: `cd cli && npx vitest run src/messages/keysCommand.spec.ts src/agentClient/help.spec.ts`.
- [ ] **Step 3: Implement**, modelled on `sendCommand` (30 s rpc timeout, the same machine id lookup).
- [ ] **Step 4: Run, see them pass**; `npm run typecheck`.
- [ ] **Step 5: Commit**: `CLI: harness keys <teammate> <key>...`.

### Task 11: `harness keys` without a permission question, as `harness send` (PM, 2026-12-08)

**Files:**
- Modify: `cli/src/engines/facets/hooks.ts` (`HARNESS_SHELL_VERBS = ['browser', 'keys']`)
- Test: `cli/src/agentClient/mcp.spec.ts`, `cli/src/engines/kit/hookSettings.spec.ts`

- [ ] **Step 1: Write the failing tests**: mcp `keys is a shell verb, never an MCP tool` (in `HARNESS_AGENT_VERBS`, not
  in `HARNESS_AGENT_TOOLS`); hookSettings: the rules Harness writes for Claude Code and Codex allow `harness keys` as
  they allow `harness browser` (that test file's existing expectations for `browser`, extended to `keys`).
- [ ] **Step 2: Run, see them fail**: `cd cli && npx vitest run src/agentClient/mcp.spec.ts src/engines/kit/hookSettings.spec.ts`.
- [ ] **Step 3: Implement** the one-word change, with a comment: a leader unsticks a builder whose engine (Codex in its
  sandbox) cannot reach the daemon without it; what it may press is Harness's to decide (the leader, the list).
- [ ] **Step 4: Run, see them pass**, and `npx vitest run src/engines/` for golden rule files.
- [ ] **Step 5: Commit**: `Engines: harness keys runs as harness send does, without a permission question`.

### Task 12: "Only the person answers" where the leader's keys now reach (draft copy, checked at final review)

**Files:**
- Modify: `cli/src/agentClient/commands.ts` (lines ~870, ~1225, ~1443, ~1658; not ~1111, ~1155 or ~1659, which are
  about words or a held state)
- Modify: `cli/src/messages/replyLocal.ts` (~43-47)
- Test: `cli/src/agentClient/commands.spec.ts`, `cli/src/agentClient/next.spec.ts`, `cli/src/messages/service.spec.ts`
  (the `reply_local` refusal)

The words, the plan's draft (PM, 2026-12-08: used as written, the final review checks them): `needs-input`'s next step `tell the person; they answer it (a question or a
permission), or the tab's leader with harness keys.`; `harness reply`'s and `reply_local`'s not-idle refusal `… it may
be waiting for an answer (a question or a permission): the person gives it, or the tab's leader with harness keys.`;
`wait`'s line `it waits for an answer (a question or a permission): the person gives it, or the tab's leader with
harness keys`.

- [ ] **Step 1: Update the specs to the new words** and see them fail: `cd cli && npx vitest run
  src/agentClient/commands.spec.ts src/agentClient/next.spec.ts src/messages/service.spec.ts`.
- [ ] **Step 2: Change the texts**; run the specs, see them pass.
- [ ] **Step 3: Commit**: `Agent texts: the person answers a dialog, or the tab's leader with harness keys`.

### Task 13: Docs: docs/joining.md and the design docs

**Files:**
- Modify: `docs/joining.md` (line 19; line ~343; the watcher's "Needs the person or held", lines ~428-433)
- Modify: `docs/design/2026-10-11-agent-client.md` (line 280)
- Modify: `docs/design/2026-10-15-agent-experience.md` (lines ~125, ~149)
- Modify: `docs/design/2026-10-10-agent-messages.md` (a section "Keys from the leader")

No failing test (docs); one commit.

- [ ] **Step 1: docs/joining.md**, as spec section 9 words it: line 19 becomes "The person answers a dialog, or the PM
  by `harness keys` within its rules below."; the "Only a PM" bullet keeps "types into" for text and adds "it may press
  keys in a builder's pane with `harness keys`"; the watcher's "Needs the person or held": the PM answers a builder's
  dialog with `harness keys` when the action stays inside the item; for production, secrets, real accounts, the user's
  own apps or services, deleting outside the worktree, pushing to the base, a release or deploy it does not, and tells
  the user in one line as today; a sign-in that needs a password or code stays with the person; a held message gets
  its Enter with `harness keys`; "Never answer a dialog or type into the builder" goes. Every other PM rule stays.
- [ ] **Step 2: agent-client.md:280**: "An agent answers no dialog, but a tab's leader may in a teammate's pane, with
  `harness keys`; an agent never closes a harness it did not start." agent-experience.md: the `needs-person` rows read
  as Task 12's words.
- [ ] **Step 3: agent-messages.md**: what `harness keys` does, the key list (any case) and limits, that it runs
  without a permission question as `harness send` does, who may (the leader, checked on the teammate's computer; "the
  same harness" is the same agent id and engine), which computers (in the person's own tab shared with another
  account, only between the person's own harnesses; another account's leader or harness refused), the core's
  `agent_keys` door, the history entry and the `⌨` mark, the measures (`agent_keys_sent`,
  `agent_keys_refused_<reason>`, counted on the sending computer), with a link to the spec. Step 2's words are draft
  copy; the final review checks them.
- [ ] **Step 4: Commit**: `docs: the PM unsticks a builder with harness keys`.

### Task 14: Desktop: key entries and the `⌨` mark

**Files:**
- Modify: `desktop/lib/agent_messages/agent_messages.dart`
- Test: `desktop/test/agent_messages_test.dart`, `desktop/test/pane_message_mark_test.dart`

**Interfaces:**
- Produces: `AgentMessage.keys` (`List<String>`, empty for a message) and `bool get isKeys`; `AgentMessage.fromJson`
  takes a row with `keys` (1-16 strings) and no `text` as `text: 'keys: ${keys.join(' ')}'`; a `messages_changed`
  payload with a `keys` list marks each recipient whose `state` is `delivered` with
  `PaneMessageMark(label: '⌨ $leader', tooltip: 'Keys from $leader: ${keys.join(' ')}')` and marks no sender; a
  refused one marks nothing; `pollRemote` does the same for another machine's recent key entry.

- [ ] **Step 1: Write the failing tests**:
  - controller: `a key command marks only its teammate's pane, for five seconds`; `a refused key command marks
    nothing`; `a log's key entry reads keys: 2 Enter; a row with neither text nor keys is skipped`; `another machine's
    recent key entry marks the pane as its frame would`.
  - pane_message_mark_test.dart, click-through in light and dark: `the leader's keys mark the teammate's header`: a
    frame `{ tabId, messageId, at, from: a0, to: [{ a1, state: 'delivered' }], keys: ['2', 'Enter'] }` → `⌨ Agent 0` in
    `a1`'s header after its title and nothing on `a0`; hovering shows `Keys from Agent 0: 2 Enter`; tapping `a1`'s pane
    (focusing it, as a person does) clears it; untouched, it is gone after 5 s.
- [ ] **Step 2: Run, see them fail**: `cd desktop && flutter test test/agent_messages_test.dart test/pane_message_mark_test.dart`.
- [ ] **Step 3: Implement** in `agent_messages.dart`; `PaneMessageMarkView` is unchanged.
- [ ] **Step 4: Run, see them pass**; `flutter analyze lib/agent_messages`.
- [ ] **Step 5: Commit**: `Desktop: the leader's keys mark the teammate's pane ⌨`.

### Task 15: Desktop: the log row

**Files:**
- Modify: `desktop/lib/agent_messages/agent_messages_view.dart` (`agentMessageStateLabel`, `_MessageRow`)
- Test: `desktop/test/agent_messages_view_test.dart`

**Interfaces:**
- Consumes: Task 14's `isKeys`.
- Produces: a key entry's state text `sent` when delivered, else its reason (error colour), with no second reasons
  line; its row reads time, `lead → api`, `keys: 2 Enter`, state.

- [ ] **Step 1: Write the failing test**: `a key command's row reads route, keys and sent; a refused one its reason`:
  open the log as the existing tests do; rows show `keys: 2 Enter` and `sent`, and `not the tab's leader` in the
  error colour; the row's semantics label reads `<time>, lead → api, keys: 2 Enter, sent`.
- [ ] **Step 2: Run, see it fail**: `cd desktop && flutter test test/agent_messages_view_test.dart`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, see it pass.**
- [ ] **Step 5: Commit**: `Desktop: Show Agent Messages lists the leader's keys`.

### Task 16: Desktop: the design doc and its gallery

**Files:**
- Modify: `desktop/design/desktop-design-system.md` (Pane header: a paragraph on the Agent Messages marks; Elements
  gallery: `pane-marks` in the section list)
- Modify: `desktop/test/elements_gallery_test.dart` (a section `pane-marks`)
- Create: `desktop/test/goldens/elements/pane-marks-light.png`, `desktop/test/goldens/elements/pane-marks-dark.png`

**Interfaces:**
- Consumes: Task 14's marks, driven through `AgentMessagesController.handleEvent` (a long `markLife`, the controller
  disposed before the test ends so no timer is left).

- [ ] **Step 1: Write the failing test**: the section `pane-marks` ("Pane marks: a message out, a message in, the
  leader's keys"), three header-like rows (title, then `PaneMessageMarkView` in the header title's style):
  `→ api`, `← lead`, `⌨ lead`. `flutter test test/elements_gallery_test.dart` fails: the images do not exist.
- [ ] **Step 2: Make the images on the Mac**: `flutter test --update-goldens test/elements_gallery_test.dart`, then the
  plain run passes (only `pane-marks-*` added; no other section's images change).
- [ ] **Step 3: The design doc**: under **Pane header**, "Agent Messages marks (`PaneMessageMarkView`; gallery
  `pane-marks`)": after the title and its activity mark, for about 5 seconds or until the pane is focused, `→ <names>`
  on a sender's pane, `← <sender>` on each recipient's, `⌨ <leader>` on a pane the tab's leader pressed keys in, and
  `→ rate limited` in the warning colour; a quieter line of the title's type at 70%, one line, truncated with an
  ellipsis, its full text on hover. Add `pane-marks` to the gallery's section list.
- [ ] **Step 4: Commit**: `Desktop design: the pane marks, ⌨ included, in the doc and the gallery`.

### Task 17: End to end on two machines (`cli/e2e/agentKeys.e2e.ts`)

**Files:**
- Create: `cli/e2e/agentKeys.e2e.ts`
- Modify only if the fleet cannot carry Agent Messages between its two machines: `cli/e2e/harness/fleet.ts` (that
  also runs the canary in PR CI)

**Interfaces:**
- Consumes: everything above, through the real daemons: `startFleet` (two machines of one account linked over the fake
  relay, `e2e/harness/fleet.ts`), `FakeBackend.agentMessages` (one tab, leader by the tab setting), the fake engines'
  `!permit <command>` dialog (`e2e/harness/fakeEngine.mjs`, digits pick a row) and `!work`; `harness keys` run as an
  agent's shell runs it (`TMUX_PANE`, as `hachiVerbs.e2e.ts`'s `harness()`).

A test-only task: its red is the same file run on the base commit, where `harness keys` is no command.

- [ ] **Step 1: Write the tests** (`until()` for every wait, no sleeps):
  - `the leader on one machine answers a builder's permission dialog on the other with a digit`: builder on B runs
    `!permit echo keyed`; leader on A `harness keys builder 1` → prints `sent`; the command runs on B (its transcript);
    A's and B's `history` hold the entry with `keys: ['1']` and `delivered`; A's window got `messages_changed` with keys.
  - `a held message's Enter` (Review Focus 1): words in B's builder box without their Enter → `harness keys builder
    Enter` → its turn starts.
  - `Esc closes a dialog; C-c interrupts a turn`: `!permit` then `Esc` → declined; `!work` then `C-c` → the turn ends
    interrupted.
  - `refusals press nothing`: another teammate (not the leader) → `not the tab's leader`; `1 2` → `one digit per
    command`; `Space` → the key list; four commands of 16 `Down` → the fourth `60 keys a minute: try again in <n> s`;
    B's screen unchanged after each refusal.
- [ ] **Step 2: Show it red**: the file alone on base `b07fa00882`,
  `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/agentKeys.e2e.ts` → the first case fails
  (`harness keys` is no command).
- [ ] **Step 3: Run it green** on the feature branch head with Tasks 2, 9 and 10 in: all pass.
- [ ] **Step 4: Commit** (one commit): `E2E: the leader's keys across two machines, and the refusals`.

---

## Verification

**1. Local gates** (`python3 scripts/local-checks.py --list` over this branch's paths answers `cli-core`):
- `cli-core`: `npm run test:core` in `cli/` (100% per file: `core/input.ts`, `core/messagesLink.ts`, `core/api.ts`,
  `core/main.ts` excepted). Run `python3 scripts/local-checks.py --run` from a clean tree at the final commit; its
  receipt goes in the PR body before that commit is pushed or the PR is marked ready.
- Desktop on macOS (the brief asks it; the script does not, as no macOS-specific Desktop file changes):
  `make desktop-test ARGS="test/agent_messages_test.dart test/agent_messages_view_test.dart test/pane_message_mark_test.dart test/elements_gallery_test.dart"`
  on the Mac; record the result.
- Also, recorded in the PR: `npm run typecheck` and `npx vitest run src/architecture.spec.ts` in `cli/` (the core's
  files unchanged: no line added to `src/architecture.coreFiles.txt`); `npm test -- src/lib/productUsage.test.ts` in
  `backend/` (the contract copied byte for byte).

**2. A real run on two of the person's computers** (local, by a tester; this Mac plus the Ubuntu VM, or a Podman box
on its own small machine if the VM is taken; the VM or box needs the PM's turn first; one VM at a time):
- Isolated local backend: `backend/` from this branch's tree (`npx tsx src/server.ts`, its own port, reachable from the
  VM), on a disposable MongoDB in Podman (replica set, `npx prisma db push`), one test user made with Prisma, a
  computer session for each machine; no real account, no production
  ([isolated end-to-end testing](../development.md#isolated-end-to-end-testing)).
- Isolated daemons from this branch's bundle (`npm run bundle` with a dev build label): on the Mac with its own
  `ADAPTER_DATA_DIR`, `HARNESS_AUTH_DIR`, `ADAPTER_COMPUTER_ID_FILE`, port and `TMUX_TMPDIR`, beside the everyday
  daemon; on the VM the same under a test HOME. Both signed in to the test user, linked (`harness remote-password set`
  on the VM, `harness link connect` on the Mac), Agent Messages on, the fake engines (`cli/e2e/harness/fakeEngine.mjs`)
  as Claude Code and Codex; one tab: leader on the Mac, a builder on the VM, a second teammate on the Mac.
- From the leader's pane, and what a person sees:
  - builder's `!permit` dialog, `harness keys builder 1` → `sent`; the dialog closes and the command runs on the VM;
  - words held in the builder's box, `harness keys builder Enter` → its turn starts;
  - a dialog, `harness keys builder Esc` → it closes; a `!work` turn, `harness keys builder C-c` → it stops;
  - refusals, each printing its line and leaving the builder's screen as it was (`tmux capture-pane` before and
    after): from the second teammate (`not the tab's leader`), `1 2` (`one digit per command`), 17 keys (`at most 16
    keys`), four commands of 16 within a minute (`60 keys a minute: try again in <n> s`), the VM's daemon stopped
    (`builder's computer is offline`);
  - both daemons' logs: one `[agent-keys]` line per command, with a tab, counts and kinds, and no name, id or key
    beyond the list.
  - Desktop (a debug build on the Mac, `--dart-define=HARNESS_DAEMON_PORT=<isolated port>` with the isolated
    `ADAPTER_DATA_DIR`): the builder's pane shows `⌨ lead` for about 5 seconds after each sent command; Show Agent
    Messages lists each command (`lead → builder`, `keys: 1`, `sent` or the refusal). Screenshots in the PR. A tester
    that cannot drive the app reports this part not run.
- The fake engines only (PM, 2026-12-08): they draw the same prompts as the real CLIs and take digits as they do. A
  run against a real Claude Code or Codex dialog comes later, outside this pull request.

**3. Windows through ConPTY** (the Windows VM, after the PM's turn, the Ubuntu VM stopped first): the branch's CLI in
a temporary Standard user's isolated home, its daemon on the pty host, signed in to the Mac's isolated local backend and
linked to the Mac's isolated daemon. A builder on Windows: the same keys from the Mac's leader (`1` into `!permit`,
Enter on held words, Esc, C-c) and the same refusals. Then the leader on Windows (`HARNESS_PANE` `<instance>:%N`) to
a builder on the Mac. No process starts in this change, so no window-flash recording is needed; say so in the PR.
Proposal for later PRs: a case for the ConPTY key path through `agent_keys` in `windows.yml`'s Windows CLI specs.

**4. PR CI**: `ci/required` with the CLI, Desktop and backend suites; `linux-e2e` runs `cli/e2e/agentKeys.e2e.ts`
(added by this PR) and, if `cli/e2e/harness/fleet.ts` changed, the canary `cli/e2e/twoAccounts.spike.e2e.ts`.
What PR CI does not run, by area:
- the full CLI end to end: one **Actions → CLI end to end → Run workflow** on the branch, since Agent Messages
  (`agentMessages.e2e.ts`, `messagesSkew.e2e.ts`) and the core's input (`questions*.e2e.ts`) are touched beyond the
  PR's own file;
- the CLI coverage gates: `cli-core` above;
- Desktop on macOS: above;
- a guest against an owner (`npm run test:guest-real`): none, guest sharing is unchanged (`agent_keys` is refused to a
  guest by the existing default-deny, Task 2's test);
- the rest (VS Code extension, Harness Device, browser and OS workflows): none, not touched.

**5. Release** (after merge, per [validation and release](../validation-and-release.md)): the backend first, with the
new measure names (`agent_keys_sent`, `agent_keys_refused_<reason>`, Task 6); then the CLI; then Desktop. A CLI that
reports the names to a backend without them loses those counts (the report is kept without them and counted as
`health_cli_report_unknown_metric`). The PR says this order.
