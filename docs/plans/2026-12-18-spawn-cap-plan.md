# The tab's pane cap is the one count (#5656): implementation plan

> **For agentic workers:** the tasks run from the phase 3 queue (`docs/joining/phases.md` phase 3), each in its own
> worktree, test first. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `harness new` is refused by count only when the tab it opens in is full, and `--tab "<name>"` opens a harness in
another tab of the account.

**Architecture:** The counts per agent and per computer leave `agentClient/commands.ts`. A new CLI module,
`agentClient/deskTab.ts`, reads the desk through this computer's daemon, picks the tab, and writes the one `pane.add`;
`harness new`, a pending start and `whoami` use it. The messages service, outside the core, says which desk tabs are shared
and writes the one log line. The core changes two numbers in `core/toolWatches.ts`.

**Tech stack:** TypeScript (Node 24, Vitest) in `cli/`; Python in `scripts/`.

**Spec:** `docs/plans/2026-12-18-spawn-cap-design.md` (approved).

## Global Constraints

- `DESK_MAX_PANES = 128`; depth 1 and 20 starts in 10 minutes stay. No count per agent or per computer. No new setting.
- A refusal comes before `agent_create` is sent, and its text ends with `Nothing was started.`
- Words logged: `TAB_FULL`, `TAB_UNKNOWN`, `TAB_DOUBLED`, `TAB_SHARED`, `TABS_UNREADABLE`, `PANE_ADDED`, `PANE_NOT_ADDED`.
  Never a tab, harness or account, by name or id.
- With `--tab`: `startedBy: 'agent'` is sent and `parentAgentId` is not.
- No Desktop, phone or backend change. The core gains no rule, list or import.
- Copy: short and sharp. Code: no semicolons, single quotes, 2 spaces. Comments say why and name #5656.
- Tests use fakes or a disposable backend: never the real account, desk or daemon.
- Commands: `export PATH=/Users/macken/.harness/runtime/node-v24.22.3-darwin-arm64/bin:$PATH HARNESS_TEST_WORKERS=4`, then
  from `cli/`: `npx vitest run <spec>` and `npm run typecheck`.
- Commit trailers: `Harness-Agent: Builder13 (builder, Claude Code, tab openharness-01)` and
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A tab name with accents typed in the other Unicode form (`Việt` from a shell against the app's) is still found. Task 3.
2. A 200 that is no desk (a proxy's page, no `tabs`) is an unreadable desk, not an account with no tabs. Task 3.
3. The answer to `pane.add` is lost but the write landed: asked again, it is in the tab, and the caller is told so. Task 3.
4. A tab's name from another account with terminal controls in it cannot redraw the caller's terminal. Task 3.
5. A harness that started while its engine installed is put in its tab by the caller's next command, cut off or not. Task 5.
   In `harness new` itself the start is recorded first, then the pane added: cut off between, the harness is still its
   starter's and may start none itself (builder's ruling at Task 4).

## Where the code differs from the spec

1. **A tab the person never named has no name on the desk.** The spec finds a tab by its name "as the person reads it in the
   app". For such a tab each window makes the name up (`desktop/lib/state/workspace_status.dart` `workspaceTabNames`), and the
   desk keeps an old default with no `nameIsCustom`. Planned: `--tab` finds a **named** tab by its name, and **any** tab by the
   start of its id. Refusals list an unnamed tab as `1a2b3c4d (no name)`.
2. **`shares` misses some shared tabs.** A tab this account shares from another of its computers, whose roster is not held
   here, is in no field: `untrustedOf` (`messages/sharedTabs.ts`) skips the owner's. Task 2 adds `deskTabs`, from the same
   backend read.
3. **`shares` is not a read on this computer only** (Design 3): it costs two backend reads, invitations and shares. Planned:
   asked only with `--tab`, for a tab the caller is not in, with Agent Messages on.
4. **`MESSAGES_OFF` also means "not awake yet"** (`awakeShares`: signed out, starting). Read as "no tab is shared", it would
   open a shared tab for a moment after a restart. Planned: only the setting kept on this computer means off; any error refuses.

## Queue

| Task | What | Depends on | Effort |
|---|---|---|---|
| 1 | The two counts go | none | high |
| 2 | Messages service: shared desk tabs, the log line | none | xhigh |
| 3 | `deskTab.ts`: the desk read, the pick, the write; the number held; ci-plan | 2 | xhigh |
| 4 | `harness new`: the full tab, `--tab`, MCP `tab` | 1, 3 | xhigh |
| 5 | A pending start keeps its tab | 4, 6 | high |
| 6 | `whoami` says the tab is full | 1, 3 | high |
| 7 | Core watch bounds, with their cost | 3 | high |
| 8 | End to end on the real desk | 4 | high |
| 9 | Docs, skill and website copy | 1, 4, 6 | medium |

Start 1 and 2 together. Longest chain: 2, 3, 4 (or 6), 5.

---

### Task 1: The two counts go

**Files:**
- Modify: `cli/src/agentClient/commands.ts`, `context.ts`, `help.ts`, `mcp.ts` (INSTRUCTIONS only), `daemon.ts` (comment L22);
  `cli/src/lib/newCommand.ts` (comment L594-597); `cli/evals/dial-skill/lib/stage.ts` (L934)
- Test: `cli/src/agentClient/commands.spec.ts`, `context.spec.ts`, `mcp.spec.ts`; `cli/src/lib/newCommand.spec.ts`;
  `cli/evals/dial-skill/stage.spec.ts` (L1251); `cli/e2e/agentClient.e2e.ts` (L186, 398, 399, 475)

**Interfaces (produces):**
- `SPAWN_LIMITS = { depth: 1, perWindow: 20, windowMs: 10 * 60_000 } as const`
- `type SpawnReason = 'DEPTH' | 'START_RATE'`
- `spawnCheck(caller: Caller, ledger: Ledger, now: number, waiting?: readonly Pending[]): { reason: SpawnReason; message: string } | null`;
  `spawnRefusal` takes the same and returns its message. `spawnCount` is unchanged.
- `tabStep(env: NodeJS.ProcessEnv): string`: `harness new … --tab "<name>"`, or under `harness mcp`
  `harness_start (tab: "<name>")`
- `refusalNext(env, error)`: for reason `TAB_FULL`, the two steps below; else `[]`
- `ContextInput` loses `limits.livePerHarness` and `closeStep`; `Context.quota` loses `maxOpen`

- [ ] **Step 1: The red tests** in `commands.spec.ts`:

```ts
it('starts one more with 60 of its own running, on a computer running 200 (#5656)', async () => {
  const d = new FakeDaemon(), mini = new FakeDaemon('mini')
  const ids = Array.from({ length: 200 }, (_, i) => `k${i}`)
  d.frames = [frame('lead', { engine: 'claude' }), ...ids.map((id) => frame(id))]
  const h = harness(d, { others: { mini } })
  ids.forEach((id, i) => started(h.ledger, i < 60 ? 'lead' : `p${i}`, id, 'm', NOW - 3_600_000))
  started(h.ledger, 'lead', 'far', 'mini', NOW - 3_600_000)
  await expect((await agentOrigin(h.deps))!.check()).resolves.toBeUndefined()
  // Nothing is counted there any more, so no other computer is asked before a start.
  expect(mini.requests).toEqual([])
  expect(SPAWN_LIMITS).toEqual({ depth: 1, perWindow: 20, windowMs: 600_000 })
})
it('tells one refused by a full tab to close one or name another tab', () => {
  const full = new AgentClientError('SPAWN_LIMIT', 'x', 'TAB_FULL')
  expect(refusalNext({}, full)).toEqual([
    { run: 'harness close <name>', when: 'one in it you are done with' },
    { run: 'harness new … --tab "<name>"', when: 'to start it in another tab' }])
  expect(refusalNext({ HARNESS_VIA_MCP: '1' }, full)[1]).toEqual({ run: 'harness_start (tab: "<name>")', when: 'to start it in another tab' })
})
```

- [ ] **Step 2:** `npx vitest run src/agentClient/commands.spec.ts`. Expected: FAIL (`You have 60 harnesses running…`).
- [ ] **Step 3: Implement.** `check` calls `spawnCheck(caller, o.ledger, s.now(), …)` and no longer `liveFor`, which only
  `existing` still uses: its comment, `contextFor`'s ("`new` still counts…") and `SPAWN_LIMITS`' say what is true now. Text:
  - `context.ts` line 3: `Yours: 1 open · 1 of 20 starts in the last 10 minutes`; the `OPEN_LIMIT` and `MACHINE_LIMIT` cases and
    `To free a place` go
  - `close`: `Next: nothing; you have 0 open.`
  - `help.ts`: `Limits: 20 starts in 10 minutes;` (from the constant)
  - `mcp.ts`: `…close it once you have its answer (harness_close). A harness another agent started may not start harnesses itself.`
- [ ] **Step 4: The old tests follow.** Depth, the rate and "nothing running yet counts" keep their cases on the new
  signatures. The cases that assert 8, 40, `OPEN_LIMIT` or `MACHINE_LIMIT` go (commands.spec L1069-1086 keeps its switch-off and
  orphan halves; L1811, 1838, 1868, 2352). L1892 ("as those machines say") becomes a test of `existing`: a name started on a
  computer that cannot be asked is still `running`. `newCommand.spec` L705 uses `START_RATE` and expects `next: []`.
- [ ] **Step 5:** `npx vitest run src/agentClient src/lib/newCommand.spec.ts`,
  `npx vitest run --config evals/dial-skill/vitest.config.ts evals/dial-skill/stage.spec.ts` and `npm run typecheck`.
  Expected: PASS. `grep -rn "livePer\|OPEN_LIMIT\|MACHINE_LIMIT\|maxOpen\|open of 8" src e2e evals/dial-skill/lib`
  prints only `core/toolWatches.ts`, which is Task 7's.
- [ ] **Step 6: Commit** `No count per agent or per computer on harness new (#5656)`.

---

### Task 2: Messages service, shared desk tabs and the log line

**Files:**
- Create: `cli/src/messages/startLog.ts`
- Modify: `cli/src/messages/service.ts` (the `shares` answer ~L3050; the action lists L3144-3146; the switch), `sharedTabs.ts`
  (`untrusted()` ~L888)
- Test: `cli/src/messages/service.spec.ts`, `service.sharedTabs.spec.ts`, `sharedTabs.spec.ts`

**Interfaces (produces):**
- `startLog.ts`: `START_WORDS` (the seven, `as const`), `type StartWord`, `isStartWord(value: unknown): value is StartWord`,
  `startLogLine(word: StartWord): string` giving `[agent-start] TAB_FULL`
- `SharedTabs.listedDeskTabs(): string[]`: every desk tab of this account's that is shared, as the last `untrusted()` read the
  shares: `share.owner ? share.tabId : memberDeskTabId(share.sharedTabId)`. Kept as `pendingByTab` is.
- `agent_messages` `{ action: 'shares' }` also answers `deskTabs: string[]`
- `agent_messages` `{ action: 'start_outcome', word }` answers `{ ok: true }`; local callers only

- [ ] **Step 1: The red tests**
  - `sharedTabs.spec.ts`, `lists the desk tab of every shared tab, either way round, held here or not`: after `untrusted()`, an
    owner whose store holds no roster of its own share gives `[<its desk tab id>]`; a member with no pin gives
    `[memberDeskTabId(id)]`; an account in no share gives `[]`. An owned share with only a pending invitation is listed.
  - `service.sharedTabs.spec.ts`, beside L182 and L596: `shares` answers `deskTabs: ['app']` for the owner and
    `deskTabs: [memberDeskTabId(id)]` for the member.
  - `service.spec.ts`, `logs how a start went by its word, and nothing else (#5656)`, console spied as at L607:

```ts
expect(await t.ask({ action: 'start_outcome', word: 'TAB_FULL' })).toEqual({ ok: true })
expect(logged).toContain('[agent-start] TAB_FULL')
expect(await t.ask({ action: 'start_outcome', word: 'openharness-01' })).toMatchObject({ error: 'UNKNOWN_ACTION' })
expect(await t.ask({ action: 'start_outcome' })).toMatchObject({ error: 'UNKNOWN_ACTION' })
expect(await t.ask({ action: 'start_outcome', word: 'TAB_FULL' }, OWNER_REMOTE)).toMatchObject({ error: 'LOCAL_ONLY' })
expect(logged.filter((line) => line.startsWith('[agent-start]'))).toEqual(['[agent-start] TAB_FULL'])
```

    And once more with Agent Messages off: it still answers `{ ok: true }`.
- [ ] **Step 2:** `npx vitest run src/messages/service.spec.ts src/messages/service.sharedTabs.spec.ts src/messages/sharedTabs.spec.ts`.
  Expected: FAIL (`UNKNOWN_ACTION`, no `deskTabs`).
- [ ] **Step 3: Implement.** `start_outcome` joins both lists (`fromHere` and the longer one). A word off the list falls to
  `unknownAction()`: no new line of copy. In `shares`, read `listedDeskTabs()` after `untrusted()`.
- [ ] **Step 4:** the same command, then `npm run test:shared-tabs` (100% of `sharedTabs.ts`). Expected: PASS.
- [ ] **Step 5: Commit** `Agent Messages says which desk tabs are shared, and logs how a start went (#5656)`.

---

### Task 3: `deskTab.ts`, the desk read, the pick and the write

**Files:**
- Create: `cli/src/agentClient/deskTab.ts`, `cli/src/agentClient/deskTab.spec.ts`
- Modify: `scripts/ci-plan.py` (`DEPENDS["cli"]` L446, `PR_READS["cli"]` L546: add `"backend/src/lib/desk.ts"`)
- Test: `scripts/tests/test_ci_plan.py` (L449)

**Interfaces:**
- Consumes: Task 2's `StartWord`, `shares.deskTabs`, `start_outcome`; `Where`, `openDaemon` (`daemon.ts`); `LedgerMember`
  (`ledger.ts`); `readAgentSettings`; `daemonFetch`, `localCredentialHeaders`; `shownText` (`lib/cleanText.ts`)
- Produces:

```ts
export const DESK_MAX_PANES = 128
export interface DeskTab { id: string; name: string; named: boolean; panes: LedgerMember[] }
export interface Added { state: 'added' | 'full' | 'gone' | 'failed'; tab: DeskTab | null }
export interface DeskDoor {
  /** Null when the desk cannot be read within 3 s. */
  tabs(): Promise<DeskTab[] | null>
  /** One `pane.add`, asked twice at most, 3 s each: adding twice is once. */
  add(tabId: string, pane: LedgerMember): Promise<Added>
  /** The desk tabs shared with another account; null when that cannot be known. */
  shared(): Promise<ReadonlySet<string> | null>
  /** Never rejects, 2 s at most: a start does not depend on its log line. */
  log(word: StartWord): Promise<void>
}
export function deskDoor(where: Where, deps?: { fetch?: typeof globalThis.fetch; open?: typeof openDaemon }): DeskDoor
export function findTabs(tabs: readonly DeskTab[], asked: string): DeskTab[]
export function fullTabs(tabs: readonly DeskTab[], caller: LedgerMember): DeskTab[]
export function fullLine(tabs: readonly DeskTab[]): string
export const tabWord: (tab: DeskTab) => string
export type Refused = { word: Exclude<StartWord, 'PANE_ADDED' | 'PANE_NOT_ADDED'>; message: string }
export function pickTab(door: DeskDoor, ask: { asked: string | null; caller: LedgerMember | null; local: boolean }): Promise<{ tab: DeskTab | null } | Refused>
export function place(door: DeskDoor, tabId: string, pane: LedgerMember): Promise<Added>
export function placedLine(added: Added, called: string, tab: string): string
```

**Rules:**
- The desk call is `settings.ts` L99's: `x-adapter-local`, `localCredentialHeaders`, `daemonFetch`. `GET /api/desk` and
  `POST /api/desk/ops` `{ ops: [{ op: 'pane.add', tabId, machineId, agentId }] }` both answer
  `{ success: true, data: { revision, tabs } }`. Anything else is unreadable. A malformed tab or pane is left out.
- `named` is `nameIsCustom === true`. `findTabs`: named tabs by name, compared `normalize('NFC').trim().toLowerCase()`; with
  none, tabs whose id is the word, or starts with it when it has 8 characters or more.
- `fullTabs`: the tabs showing the caller, when there is one and every one holds `DESK_MAX_PANES` or more; else `[]`.
- `tabWord`: `"<name>"` through `shownText`, or `tab 1a2b3c4d`.
- `shared()`: an empty set when this computer keeps `agentMessages` off; else `deskTabs` from `{ action: 'shares' }`, 5 s at most;
  null on any error or with no `deskTabs` (an older daemon).
- `pickTab`, with no tab asked: no read unless the caller is known and the start is `local`; unreadable is `{ tab: null }`.
  With a tab asked, in order: unreadable, unknown, doubled, full, shared. `shared()` is asked only when the caller is not in it.
- `place` adds, then logs `PANE_ADDED` or `PANE_NOT_ADDED`.

**Copy:**

| Word | Message |
|---|---|
| `TAB_FULL` | `"openharness-01" is full: a tab holds 128 harnesses. Nothing was started.` Two: `"a" and "b" are full: …`. Unnamed: `Tab 1a2b3c4d is full: …` |
| `TAB_UNKNOWN` | `No tab is named "x". Tabs: "a", "b", 1a2b3c4d (no name). Nothing was started.` None: `No tab is named "x": this account has no tabs. Nothing was started.` |
| `TAB_DOUBLED` | `2 tabs are named "x". Use the start of its id: 1a2b3c4d, 9f8e7d6c. Nothing was started.` |
| `TAB_SHARED` | `"x" is shared with another account. Only the person puts a harness there, in the app. Nothing was started.` |
| `TABS_UNREADABLE` | `Harness could not read your tabs. Try again in a moment. Nothing was started.` Shares: `Harness could not tell whether "x" is shared with another account. Try again in a moment. Nothing was started.` |

`placedLine`, with `called` the harness and `tab` the tab as `tabWord` gives it or `its tab`:
added `The person sees it in "X".`; full `gpu runs, but "X" filled meanwhile. It is in ⌘O.`; gone
`gpu runs, but "X" was closed meanwhile. It is in ⌘O.`; failed `gpu runs, but Harness could not put it in "X". It is in ⌘O.`

- [ ] **Step 1: The red tests** in `deskTab.spec.ts`, with a fake `fetch` as `settings.spec.ts` has, a fake `open`, and a door of
  plain functions for `pickTab`:

```ts
it('holds the number the backend holds', () => {
  const source = readFileSync(new URL('../../../backend/src/lib/desk.ts', import.meta.url), 'utf8')
  expect(Number(/^export const DESK_MAX_PANES = (\d+)$/m.exec(source)?.[1])).toBe(DESK_MAX_PANES)
})
```

  - `finds a tab by name in any case`: `OpenHarness-01` finds `openharness-01`; `Việt` in NFD finds it in NFC; two of one name
    gives both; the first 8 characters of an id give that one; 7 give none; `New Tab` finds no unnamed tab.
  - `is full only when every tab showing the caller is`: at 127 `[]`; at 128 that tab; in two, one with room, `[]`; in none, `[]`.
  - `refuses a named tab by its word, in order`: each row of the copy table, exact text; a full shared tab is `TAB_FULL`.
  - `asks what is shared only for a tab the caller is not in`: caller in a shared tab gives that tab and `shared` is never called;
    not in it gives `TAB_SHARED`; a caller of null (a person, a program) gives `TAB_SHARED`; `shared()` null gives
    `TABS_UNREADABLE`.
  - `goes ahead with an unreadable desk and no tab named`: `{ tab: null }`; with one named, `TABS_UNREADABLE`.
  - `never reads the desk for a start with no tab and no pane of its own, or on another computer`: `tabs` is not called.
  - `takes a 200 that is no desk as unreadable`: `'<html>'`, `{ success: true, data: {} }` and a 401 all give null; one malformed
    tab among two leaves the other.
  - `adds a pane once, asks again when the answer is lost, and reads whether it is there`: the first try rejects and the second
    answers with the pane, `added` after 2 calls; a tab without the pane `full`; no such tab `gone`; two failures `failed`.
    The body is exactly the op above.
  - `shows a name with no terminal controls`: a name holding `\u001b[2J` comes out of `fullLine` without `\u001b`.
  - `knows what is shared, or says it does not`: Agent Messages off gives an empty set and `open` is never called; on,
    `['a']`; `{ error: 'MESSAGES_OFF' }`, an answer without `deskTabs` and a rejected `open` each give null.
  - `logs the word and never fails the start`: `place` sends `start_outcome` with `PANE_ADDED`; a rejected `open` resolves.
- [ ] **Step 2:** In `test_ci_plan.py` L449 the loop's list becomes
  `["backend/src/lib/deviceAckCore.ts", "backend/src/lib/desk.ts"]`, and after it:

```python
        # The CLI holds the backend's panes a tab (agentClient/deskTab.spec.ts), so that file alone runs its suite (#5656).
        self.assertEqual(planner.select(["backend/src/lib/desk.ts"])[0],
                         {"backend", "cli", "cross-read-scan", "mobile", "website"})
```

- [ ] **Step 3:** `npx vitest run src/agentClient/deskTab.spec.ts`, and from the root
  `python3 -m unittest scripts.tests.test_ci_plan`. Expected: FAIL (no module; `cli` not selected).
- [ ] **Step 4: Implement** the module and the two `ci-plan.py` entries, with the why beside them as their neighbours have.
- [ ] **Step 5:** the same commands and `npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Commit** `The CLI reads the desk: which tab, whether it has room, and the one write (#5656)`.

---

### Task 4: `harness new`, the full tab, `--tab` and MCP `tab`

**Files:**
- Modify: `cli/src/lib/newCommand.ts`, `cli/src/agentClient/mcp.ts` (`harness_start`), `cli/src/agentClient/commands.ts`
  (`REFUSED_CODES`), `cli/src/cli.ts` (both `newCommand` calls, L3110 and L3134)
- Test: `cli/src/lib/newCommand.spec.ts`, `cli/src/agentClient/mcp.spec.ts`

**Interfaces:**
- Consumes: `pickTab`, `place`, `placedLine`, `tabWord`, `DeskDoor`, `deskDoor` (Task 3); `refusalNext` (Task 1)
- Produces: `NewArgs.tab: string | null`; `NewCommandDeps.desk: () => DeskDoor` (called only when a tab is asked for or the
  caller has a pane here); `REFUSED_CODES` gains `'TAB_SHARED'`

- [ ] **Step 1: The red tests** in `newCommand.spec.ts`. `deps()` gains `desk: () => door()`, a fake whose `tabs` answers null
  unless set, recording `adds` and `words`. The first test that parses nothing gains `tab: null`.
  - `refuses a start whose tab is full, before anything is asked of the machine`: origin with `parentAgentId: 'lead'`, its one tab
    at 128: exit 5, `socket.sent` is `[]`, `words` is `['TAB_FULL']`, and `err` is the message, then
    `Next: harness close <name>  (one in it you are done with)\n  or: harness new … --tab "<name>"  (to start it in another tab)`.
    `--json`: `{ ok: false, error, code: 'SPAWN_LIMIT', reason: 'TAB_FULL', next }`. At 127 it starts.
  - `opens it in the tab named, in any case`: `--tab SOLO`: exit 0; the `agent_create` payload has `startedBy: 'agent'` and no
    `parentAgentId`; `adds` is `[['t-solo', { machineId: 'm2', agentId: 'a9' }]]`; the effect line is
    `The person sees it in "Solo".` and not `beside you`; `words` is `['PANE_ADDED']`. `--json` has it as `effect`.
  - `records the start before it adds the pane`: `add` pushes `'add'` and `created` pushes `'created'` to one list, which is
    `['created', 'add']`.
  - `says when the tab filled meanwhile`: `add` answers `full`: exit 0, `gpu runs, but "Solo" filled meanwhile. It is in ⌘O.`,
    `words` is `['PANE_NOT_ADDED']`.
  - `refuses a tab unknown, doubled, shared or unreadable`: exits 2, 2, 5 and 1; each sends no `agent_create` and logs its word.
    Shared, `--json`: `code: 'TAB_SHARED'`, `next: []`.
  - `starts with no tab named when the desk cannot be read`: exit 0 and `parentAgentId: 'lead'` as before.
  - `on another computer`: without `--tab` a full tab here refuses nothing and the desk is not read; with it, the pane has that
    computer's id.
  - `for a person`: no origin, `--tab Solo`: the pane is added and `The person sees it in "Solo".` takes the place of
    `Open it in Harness with ⌘O.`
  - `checks the limits first`: a `check` that refuses is never followed by a desk read.
  - `--tab` alone: exit 2, `--tab needs a value.`
  - In `mcp.spec.ts`: `harness_start` with `tab: ' Solo '` runs `['new', 'claude', '--tab', 'Solo', …]`; without it the argv is as
    today.
- [ ] **Step 2:** `npx vitest run src/lib/newCommand.spec.ts src/agentClient/mcp.spec.ts`. Expected: FAIL
  (`Unknown option --tab.`).
- [ ] **Step 3: Implement.**
  - Right after `await origin?.check()`: `pickTab` with caller `{ machineId: deps.localMachineId, agentId: origin.parentAgentId }`
    or null. A refusal is logged, then thrown: `TAB_FULL` as `AgentClientError('SPAWN_LIMIT', message, 'TAB_FULL')`, `TAB_SHARED`
    as `AgentClientError('TAB_SHARED', message, 'TAB_SHARED')`, unknown and doubled as `NewUsageError`, unreadable as `Error`.
  - `parent` is null with `--tab`. After the create is `created`, `origin.created`, then `place`. `placedLine` replaces the
    origin's `effect`. An agent the machine gave no id is `failed`.
  - In the text branch of the catch, print `formatNext(refusalNext(env, refused))` after the message when it is not null.
  - `NEW_USAGE`: `  --tab <name>   open it in that tab of yours, by its name or the start of its id`
  - MCP `tab`: `The tab to open it in, by its name or the start of its id. Left out: beside you.` Its argv goes after `--model`.
  - `cli.ts`: `deskDoor({ ...whereFor(undefined), port: daemonPort() })`, the daemon `harness new` starts on.
- [ ] **Step 4:** the same command, `npx vitest run src/agentClient` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `harness new: refused by a full tab, and --tab opens it in another (#5656)`.

---

### Task 5: A pending start keeps its tab

**Files:**
- Modify: `cli/src/agentClient/ledger.ts` (`Pending.creation`, `parsePending`), `cli/src/agentClient/commands.ts` (`askAfter`,
  `recordMade`, `agentOrigin.pending`), `cli/src/lib/newCommand.ts` (the `pending` call and its note)
- Test: `cli/src/agentClient/ledger.spec.ts`, `commands.spec.ts`, `cli/src/lib/newCommand.spec.ts`

**Interfaces:**
- Consumes: `place`, `placedLine`, `tabWord` (Task 3); `ClientDeps.desk` (Task 6)
- Produces: `Pending.creation.tabId?: string`; `NewOrigin.pending?(machineId, creation: { creationId: string; name: string; engine: string; tabId?: string }): string | null`

- [ ] **Step 1: The red tests**
  - `ledger.spec.ts`: a pending line keeps `tabId: 't-solo'`; one that is not `^[A-Za-z0-9_-]{1,64}$` is dropped and the line
    kept.
  - `commands.spec.ts`, beside L1920: `puts a harness that started by itself in the tab it was asked for, once`. The caller's
    row has `tabId: 't-solo'` and its status is `created`. After `psCommand([])`: `adds` is
    `[['t-solo', { machineId: 'm', agentId: 'k1' }]]`, and inside `add` `ledger.parentOf(k1)` was still null (a verb cut off there
    is finished by the next). A second `ps` adds nothing more. With `add` answering `full`, `err` is
    `["cx runs, but \"Solo\" filled meanwhile. It is in ⌘O."]`; with `gone`, `its tab was closed meanwhile`. Another harness's
    row is placed too and prints nothing to this caller. A row with no `tabId` never opens the desk.
  - `newCommand.spec.ts`: an agent's `--tab Solo` still installing calls `pending` with `tabId: 't-solo'`, adds nothing, and its
    note ends `do not start it again. Your next harness command then puts it in "Solo".`
- [ ] **Step 2:** `npx vitest run src/agentClient/ledger.spec.ts src/agentClient/commands.spec.ts src/lib/newCommand.spec.ts`.
  Expected: FAIL.
- [ ] **Step 3: Implement.** `recordMade`: return early on a recorded parent as today; with a `tabId`, `place`; then record. Say a
  state other than `added` through `s.err`, so `--json` stays one object, and only for the caller's own row.
- [ ] **Step 4:** the same command and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `A harness still installing is put in its tab once it has started (#5656)`.

---

### Task 6: `whoami` says the tab is full

**Files:**
- Modify: `cli/src/agentClient/commands.ts` (`ClientDeps`, `setup`, `contextFor`, `whoamiCommand`), `context.ts`
- Test: `cli/src/agentClient/commands.spec.ts`, `context.spec.ts`

**Interfaces:**
- Consumes: `fullTabs`, `fullLine`, `deskDoor`, `DeskDoor` (Task 3); `tabStep` (Task 1)
- Produces: `ClientDeps.desk?: (where: Where) => DeskDoor`, `deskDoor` by default; `ContextInput.full: string | null` and
  `ContextInput.tabStep: string`; `CanStartReason` gains `'TAB_FULL'`

- [ ] **Step 1: The red tests.** The `harness()` helper in `commands.spec.ts` gains a `desk` whose `tabs` answers null, so no spec
  opens a real one.
  - `context.spec.ts`: with `full: '"openharness-01" is full: a tab holds 128 harnesses.'` line 2 is
    `Can start harnesses: only in another tab. "openharness-01" is full: a tab holds 128 harnesses. Close one in it, or: harness new … --tab "<name>"`
    and `canStart` is `{ ok: false, reason: 'TAB_FULL', message: <that>, fix: 'harness new … --tab "<name>"', fixBy: 'you' }`.
    Depth, the rate and the switch off come before it.
  - `commands.spec.ts`: `whoami` from a pane in a tab of 128 says so; in two tabs, one with room, `Can start harnesses: yes.`;
    an unreadable desk, `yes`. A caller refused already (switch off), one outside Harness, `ps` and `close` never read the desk.
- [ ] **Step 2:** `npx vitest run src/agentClient/context.spec.ts src/agentClient/commands.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `contextFor(s, o, full: string | null = null)`. `whoamiCommand` reads the desk only when
  `contextFor(s, o).canStart?.ok` and the caller is in a pane. `harness mcp` gives whoami 5 s, so the 3 s read fits.
- [ ] **Step 4:** the same command, `mcp.spec.ts` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `whoami says when your tab is full (#5656)`.

---

### Task 7: Core watch bounds, with their cost

**Files:**
- Modify: `cli/src/core/toolWatches.ts` (L15-19)
- Test: `cli/src/core/toolWatches.spec.ts`

**Interfaces (produces):** `TOOL_WATCH_MAX_AGENTS = 128`, `TOOL_WATCHES_MAX = 160`, literals of the core's own

- [ ] **Step 1: The numbers before.** A throwaway script in the scratchpad, never committed, run with `npx tsx` at this commit and
  again after Step 4. It fills `createToolWatches` with `TOOL_WATCHES_MAX` watches of `TOOL_WATCH_MAX_AGENTS` names, then times
  200,000 calls, the median of 5 runs, of: `tell` for a harness no watch names; `tell` for one every watch names, its state
  alternating so each call sends; `follows` for one no watch names. It prints ns a call and the heap the full watches hold.
- [ ] **Step 2: The red test** in `toolWatches.spec.ts`:

```ts
it('follows a full tab, and lets each of its harnesses wait (#5656)', () => {
  expect(TOOL_WATCH_MAX_AGENTS).toBe(DESK_MAX_PANES) // from '../agentClient/deskTab.js'
  expect(TOOL_WATCHES_MAX).toBe(160)
})
```

  A spec may import it; the module may not (the core loads nothing of the agent client's).
- [ ] **Step 3:** `npx vitest run src/core/toolWatches.spec.ts`. Expected: FAIL (8 is not 128).
- [ ] **Step 4: Implement** the two numbers. Comments: a wait follows a full tab (`DESK_MAX_PANES`, held by the spec); above the 128
  harnesses of one, so each can wait, and still bounded. Nothing names `SPAWN_LIMITS`.
- [ ] **Step 5:** the same command, then `npx vitest run src/architecture.spec.ts src/testing/coreSpecs.spec.ts`. Expected: PASS,
  with both lists unchanged. Report the table, before and after. One event's cost follows the number of watches (64 to 160),
  not the names.
- [ ] **Step 6: Commit** `A wait follows a full tab by push (#5656)`.

---

### Task 8: End to end on the real desk

**Files:**
- Modify (test only): `cli/e2e/sharedTabs.e2e.ts`

It has what this needs: the real backend, two accounts, a tab shared between them (`sharedPair`), and `harness <args>` from a
pane. Its backend needs `HARNESS_E2E_SERVICES_DIR`, so GitHub skips it and it runs on the Mac.

- [ ] **Step 1: The test** `harness new opens in the tab it names, and never in a full or shared one`, with accounts of its own
  (`named('alice', 'newtab')`, `named('bob', 'newtab')`, added to `startRealBackend`). After `sharedPair`: turn
  `agentsStartAgents` on, rename `app` with `nameIsCustom`, create a named tab `Solo` (id `solo`) holding a second harness of
  Alice's, `out`. Then:
  - from `out`, `new claude kid --name kid --tab SOLO -- hello`: exit 0, `The person sees it in "Solo".`; `GET /api/desk` has kid
    once, in `solo`; its frame has `startedBy: 'agent'` and `parentAgentId: null`
  - from `out`, `--tab app`: exit 5, `"app" is shared with another account`; `agents_list` is no longer than before
  - from the lead, which is in `app`, `--tab app`: exit 0, and the desk has it in `app`
  - fill `solo` to 128 with `pane.add`s of made-up ids; from `out`, `new claude late --name late -- hello`: exit 5,
    `"Solo" is full: a tab holds 128 harnesses. Nothing was started.`
  - the daemon's log has `[agent-start] PANE_ADDED`, `TAB_SHARED` and `TAB_FULL`, and no `[agent-start]` line has `Solo`, `app` or
    an agent id
- [ ] **Step 2:** `HARNESS_E2E_SERVICES_DIR="$HOME/test-services" npx vitest run --config vitest.e2e.config.ts e2e/sharedTabs.e2e.ts -t "harness new opens"`.
  Expected: 1 passed. `skipped` is not a pass. It is green at once, as Task 4 made it so: show it red by running it on Task 1's
  commit (`Unknown option --tab.`).
- [ ] **Step 3: Commit** `End to end: harness new --tab on the real desk (#5656)`.

---

### Task 9: Docs, skill and website copy

**Files (no test; one commit):**
- `docs/cli.md` ~L236-250 (`--tab`), L383 (`Yours: <open> open · …`)
- `docs/design/2026-10-11-agent-client.md` L128-155 (`--tab` opens it in the tab named), L273-274 (the two counts go; a full tab
  refuses), L423-432 (`new` counts starts and depth only)
- `docs/design/2026-10-15-agent-experience.md` L66, the cases table (the two rows go, the full tab's comes), L99 (`maxOpen` goes),
  L104-105, the **Cost** paragraph (whoami's one desk read), L127, L163 (`TAB_FULL`)
- `plugins/harness/skills/harness/SKILL.md` L132 (`tab`), L139
- `website/public/agents/index.html` L293 (`tab?`), L324-328; `website/public/llms.txt` L45

- [ ] **Step 1:** State what is true now: `20 starts in 10 minutes`; `a tab holds 128 harnesses, and a full one refuses the start`;
  one level; `--tab "<name>"` opens it in another tab. Dated files in `docs/plans/` are history and stay.
- [ ] **Step 2:** `grep -rnE "8 live|40 live|of <max>|OPEN_LIMIT|MACHINE_LIMIT|maxOpen" docs/cli.md docs/design plugins website/public`
  prints nothing about these limits, and `website/scripts/agents-site.spec.ts` passes (it holds the pages to `NEW_USAGE`).
- [ ] **Step 3: Commit** `Docs and site: the tab's cap is the one count (#5656)`.

---

## Verification

**End to end** (macOS, this Mac Studio; isolated daemons and a disposable in-memory backend; made-up accounts only):

1. Task 8's test, as its Step 2 runs it, on the final head. A person would see the new harness in `Solo` and nothing new in `app`.
   No GitHub workflow runs it.
2. `npx vitest run --config vitest.e2e.config.ts e2e/agentClient.e2e.ts`: an agent starts, waits for, reads and closes one with no
   `--tab`. Its fake backend serves no desk, so this is also the unreadable desk. On GitHub, `linux-e2e` runs it, as the branch
   changes it.

Nothing needs the user, a phone, a dial or a Desktop window: no app changes, and each shows a pane it did not add as it does one
added on another computer.

**What PR CI does not run:**
- `npm run test:core` on macOS: `core/toolWatches.ts` and its spec change.
- The full CLI end-to-end suite: one run on the branch, **Actions → CLI end to end → Run workflow**, for a user-facing CLI flow.
- The others: none. No engine hook, guest, Desktop, device or OS code changes.

**Local gates** (`python3 scripts/local-checks.py --list` on this plan's paths): `cli-core` (`npm run test:core`, macOS).

**In the pull request body:** Task 7's table; the red then green runs; platforms (macOS here, Linux in CI, Windows by the same local
call as `harness settings`). `scripts/ci-plan.py` changes, so two security reviews and a merge by hand. Builder07 reviews the core
change. Draft until #5642 merges, then rebased on main.

## Decided by Leader01 (2026-12-18)

1. **A tab the person never named** (above): found only by the start of its id, which a refusal lists. Matching the desk's old
   default could open a harness in the wrong tab, since the person reads another name there.
2. **`--tab` into a shared tab, run by a person or a program at a terminal.** No caller is in any tab then: refused, as the
   rule is written. The CLI cannot tell a person from a program there, and the app does it in one step.
