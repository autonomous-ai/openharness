# One account id on every computer: implementation plan (#5962)

> **For agentic workers:** REQUIRED: run this plan with hn-crew phase 3, task by task. Each task is test-first: a red
> commit (the failing tests), then the code commit. Steps use checkbox (`- [ ]`) syntax.

**Goal:** an engine account's id is `sha256(":<engine>:<path or default>")[0:16]` in the daemon, the Desktop and the
phone on every platform, the apps use the daemon's own id where it sends one, and the ids stored with a machine id (the
services in the core's process, as on Windows) follow their accounts.

**Architecture:** the CLI's `profileId(engine, pathOrDefault)` loses its machine id, and so does every caller and the
plumbing that served only it. The Desktop's and the phone's `accountId(engine, pathOrDefault)` replace `swarmProfileId`;
all three are pinned by one vector file. The Desktop takes System default's id from the daemon's row, and an agent's
folder equal to System default's row path names System default. The accounts store, at the look where a folder's id
changes, moves that account's setup record and the ids in `accounts-state.json` before it saves the new ids.

**Tech stack:** TypeScript daemon (vitest), Flutter Desktop and phone (flutter_test).

**Spec:** [2026-12-22-edge-machine-id-design.md](2026-12-22-edge-machine-id-design.md) (design B, approved by the
leader with conditions on #5962). Read it whole before your task; this plan adds only what the code made concrete.

## Global constraints

- Root `AGENTS.md`, `cli/AGENTS.md`, `desktop/AGENTS.md` and `desktop/CLAUDE.md`.
- **One formula.** The UTF-8 bytes of `":" + engine + ":" + pathOrDefault`, sha256, the first 16 lowercase hex
  characters. `pathOrDefault` is the literal `default` for System default. No machine id anywhere, and no second
  formula kept for old ids (spec, "Mixed versions"): no fallback, no "either id" match.
- **The shared vector** is `cli/src/engines/__fixtures__/account-id-vectors.json` (Task 1). `cli/src/engines/` is
  already in `PR_READS` for `desktop` and `mobile` (`scripts/ci-plan.py`), so no `scripts/` change is needed. The
  JSON names no `desktop/` or `mobile/` path, and Dart code names CLI files by bare name (`claudeHomes.ts profileId`),
  never by a `cli/src/lib/…` path: the cross-read scan reads quoted paths as reads.
- **The core.** No change to code under `cli/src/core/`, and no line added to `cli/src/architecture.coreFiles.txt` or
  `architecture.coreSpecs.txt`. `cli/src/lib/claudeHomes.ts` is a core-loaded file: its edit keeps it within
  `cli/coverage-baseline.core.json`. Task 2 edits one test line in each of three specs under `cli/src/core/agents/`
  (open question 1).
- **The apps** compute an id only from a folder an agent reports. Where the daemon sends an id (a profiles row), they
  use it.
- **No UI change.** No element, copy or layout changes, so the design doc and its gallery stay as they are. The phone
  has no change-agent menu: it shows no current-account mark, only Find's rows that name an agent's account
  (`agentAccountLabel`), so its check is the row-naming test (Task 6).
- **The re-key** (Task 3): idempotent, no lock. Each step writes what every writer would write, and a step done
  already is a no-op. One log line with the count, no id, path or name.
- Nothing on the MacbookPro spawns Codex: no `npm run test:core` and no e2e run there. Run the touched specs with
  vitest and the touched Flutter tests. `cli-core` runs on the Mac Studio (Verification).
- Every commit carries the builder's `Harness-Agent` trailer (`docs/joining/roles.md`). Name no other app in code,
  comments, commits or the PR (say "host app").
- **The PR body** starts with a Design section (stored data changes on Windows): what moves and in what order, the two
  daemons case, and rollback (an older CLI writes ids with a machine id again at its look and starts a fresh setup
  record; updating again keeps the record under the new id and drops the old one). It names the platforms: macOS,
  Linux and Windows (CLI); the Desktop on all three; the phone.

## Review focus

1. **A folder that isn't there at the first look** (an unplugged disk). It keeps its stored id until a look finds it,
   and that look moves its record. Test in Task 3.
2. **A record already under the new id** (an update after a rollback to an older CLI). It is kept, and the old one is
   dropped. Test in Task 3.
3. **A Codex agent on System default whose folder is written as Windows writes it** (`C:\Users\me\.codex`). It is
   marked, by the exact text the daemon's row sends. Test in Task 5.
4. **An older Claude CLI that names System default with the literal `default`.** The plain usage read still answers
   it, and no `usage_read` sends `default` as a profile id. Test in Task 5.
5. **A folder name with letters outside ASCII** (Vietnamese). Node and Dart give one id from its UTF-8 bytes. The
   vector entry is in Task 1, and Tasks 2, 4 and 6 read it.

---

## Tasks

| # | Task | Depends on | Effort |
|---|---|---|---|
| 1 | The shared vector | none | medium |
| 2 | CLI: one formula, no machine id | 1 | high |
| 3 | CLI: stored ids follow their accounts | 2 | xhigh |
| 4 | Desktop: one formula, ids as macOS makes them | 1 | high |
| 5 | Desktop: System default's own id, and its folder names it | 4 | high |
| 6 | Phone: one formula, Find names the account | 1 | high |

Longest chains: 1 → 2 → 3 and 1 → 4 → 5 (three tasks each). Tasks 2, 4 and 6 start together once 1 is in: they share
no file.

---

### Task 1: The shared vector

No behavior changes, so there is no test: one commit.

**Files:**
- Create: `cli/src/engines/__fixtures__/account-id-vectors.json`

**Interfaces (produces):** `{ "about": string, "vectors": [{ "engine": "claude" | "codex", "pathOrDefault": string,
"id": string }] }`, read by Tasks 2, 4 and 6.

- [ ] **Step 1: Write the file**, `about` saying the formula in one sentence, with these vectors (the last path is
  `/home/th\u1ea3o/.claude-work`, written with that escape):

  | engine | pathOrDefault | id |
  |---|---|---|
  | claude | `default` | `94f419e212902b56` |
  | codex | `default` | `23e25eed06d3e1ee` |
  | claude | `/home/me/.claude-work` | `05835171fd043574` |
  | codex | `/home/me/.codex-a` | `797d17df460c5c61` |
  | codex | `/home/me/.codex-b` | `b660403fe02650c4` |
  | claude | `C:\Users\me\.claude-work` | `111c947a302900ea` |
  | codex | `C:\Users\me\.codex` | `a09a994e5990bdb4` |
  | claude | `/home/thảo/.claude-work` | `b18d7953ff67931d` |

- [ ] **Step 2: Check each id outside the code**: `printf '%s' ':claude:default' | shasum -a 256 | cut -c1-16`, one
  line for each vector (`94f4…` is the daemon's System default id in the spec's reproduction).
- [ ] **Step 3: Commit.**

---

### Task 2: CLI: one formula, no machine id

**Files:**
- Modify: `cli/src/lib/claudeHomes.ts` (`profileId`, `profileFor`, `listClaudeProfiles`, the header and `profileId`
  comments), `cli/src/lib/claudeProfiles.ts` (`linkClaudeProfile`, `namesDefaultAccount`, `profileHome`),
  `cli/src/accounts/store.ts` (`StoreDeps`, the three `profileId` calls), `cli/src/services/accounts.ts`
  (`createAccountStore`'s deps and the comment above it), `cli/src/services/usage.ts` (`readerOf`, `signedIn`),
  `cli/src/services/models.ts` (`codex_profiles_list`, `claude_profiles_list`, `claude_profile_link`)
- Test: `cli/src/lib/claudeProfiles.test.ts`, `cli/src/services/usage.spec.ts`, `cli/src/services/models.spec.ts`,
  `cli/src/services/accounts.spec.ts`, `cli/src/accounts/store.spec.ts`; dropping the argument only:
  `cli/src/accounts/{events,switcher,watch,exchange,folders,choices}.spec.ts`, `cli/src/services/engineProbe.spec.ts`,
  `cli/src/lib/resumeAgentService.spec.ts`, `cli/src/core/agents/{restartHome,restoreLaunch,restart}.spec.ts`

**Interfaces (produces):**
- `profileId(engine: 'claude' | 'codex', pathOrDefault: string): string`
- `profileFor(path: string, real: string, home: string, isDefault?: boolean): ClaudeProfile`
- `listClaudeProfiles(observedPaths?: readonly string[], options?: { home?: string; environment?: NodeJS.ProcessEnv }): ClaudeProfile[]`
- `linkClaudeProfile(path: string): { profile: ClaudeProfile } | ClaudeProfileError`
- `profileHome(engine: string, id: string, options?: { home?: string; environment?: NodeJS.ProcessEnv }): Promise<string | 'default' | null>`
- `StoreDeps` is `DefaultsDeps & { now(): number }`: no `machineId`.

- [ ] **Step 1: Write the failing tests**
  - `claudeProfiles.test.ts`:
    - `profileId is the shared vector's: an engine and a folder or default, with no machine id`. Read the JSON with
      `readFileSync(new URL('../engines/__fixtures__/account-id-vectors.json', import.meta.url))`, then for each entry
      `expect(profileId(engine, pathOrDefault)).toBe(id)`.
    - The `profileId is stable…` test now says it depends on engine and path:
      `new Set([profileId('claude', '/a'), profileId('codex', '/a'), profileId('claude', '/b')]).size === 3`.
    - The `/h/.local/share/harness/claude-profiles/2` pin becomes `50958e1da30f942f`. System default's row in
      `listClaudeProfiles` is `94f419e212902b56`.
  - `usage.spec.ts`: `usage_read answers the app's System default id, whatever machine id the core has`. Use
    `it.each` over `['signed in, in the core\'s process', 'machine-1']` and `['in a process of its own', '']`, with
    `fakeCore({ dataDir, daemon: { machineId: () => id } })`:
    - `{ engine: 'claude', id: '94f419e212902b56' }` answers providers `['claude']`, and
      `{ engine: 'codex', id: '23e25eed06d3e1ee' }` answers `['codex']`. Today `machine-1` gets `PROFILE_UNKNOWN`:
      this is where the reproduction's ids meet.
    - A linked Claude folder's `profileId('claude', real)` answers `outcome: 'answered'`.
  - `models.spec.ts`: `claude_profiles_list and codex_profiles_list answer one id per folder whatever machine id the
    core has`. With the daemon's machine id `machine-1` and then `''`: System default's rows are `94f4…` and `23e2…`,
    and a folder's row has the same id in both.
  - `services/accounts.spec.ts`: the `idOf` helper loses its machine id. Add `accounts_list names System default by
    94f419e212902b56 whatever machine id the core has` (`machine-1` and `''`).
  - `store.spec.ts`: the `machine-2` cases (around lines 330-341) become `a store names System default 94f4… and a
    folder profileId('claude', path)`. Helpers drop `MACHINE`.
- [ ] **Step 2: Run them and see them fail.** Run `cd cli && npx vitest run src/lib/claudeProfiles.test.ts
  src/services/usage.spec.ts src/services/models.spec.ts src/services/accounts.spec.ts src/accounts/store.spec.ts`.
  Expected: the vector, `usage_read` (`PROFILE_UNKNOWN`), models and accounts cases fail. Commit the red tests.
- [ ] **Step 3: Implement** the signatures above, and the machine id goes from every caller:
  - `usage.ts`: `readerOf`, and `signedIn`'s `profileId(engine, 'default')`.
  - `models.ts`: the three requests.
  - `services/accounts.ts`: `createAccountStore` takes no machine id, and the comment "The core's own id, as the usage
    service has it…" goes.
  - `accountsFrom` and `look` in `store.ts` call `profileId(engine, …)`.
  - `profileId`'s comment says that no path or account name leaves the computer through the id, and that the id is
    scoped by its computer wherever it is used.
  - Drop the second argument from every spec in the Files list.
- [ ] **Step 4: Run them and see them pass.** Run the same command, then `npx vitest run src/accounts/
  src/core/agents/restartHome.spec.ts src/core/agents/restoreLaunch.spec.ts src/core/agents/restart.spec.ts
  src/services/engineProbe.spec.ts src/lib/resumeAgentService.spec.ts src/testing/coreSpecs.spec.ts`. Then
  `npm run typecheck` must be clean.
- [ ] **Step 5: Commit.**

---

### Task 3: CLI: stored ids follow their accounts

Checked against the code: `accounts.json`'s `folders[].id` is the id as stored (`folderFrom`), and `look()` overwrites
it (`store.ts` ~265 for a folder it sees, ~277 for System default). A folder the look doesn't see keeps its stored id.
So the old id is the folder's `id` just before that overwrite, and a newly made folder (`id: ''`) moves nothing. The
move runs at any look where an id changes. That includes a Linux home move that changes a folder's path, which has
the same cause.

**Files:**
- Create: `cli/src/accounts/setupRecords.ts`
- Modify: `cli/src/accounts/store.ts` (the inner `look`, the store's `look` and `add`), `cli/src/accounts/setup.ts`
  (`recordFile`, ~128), `cli/src/accounts/folders.ts` (`forgetSetup`, ~245)
- Test: `cli/src/accounts/store.spec.ts`

**Interfaces:**
- Consumes: `profileId(engine, pathOrDefault)` and `StoreDeps` from Task 2.
- Produces, in `setupRecords.ts`:
  - `setupRecordFile(dataDir: string, id: string): string`, which is `<dataDir>/accounts-setup/<id>.json`. `setup.ts`
    and `folders.ts` call it.
  - `copySetupRecord(dataDir: string, from: string, to: string): Promise<void>` writes `<to>.json` with
    `<from>.json`'s bytes, whole or not at all: `atomicWriteFileAsync(…, 'cache', { exclusive: true, durable: true })`.
    An existing `<to>.json` is kept, and a missing `<from>.json` means nothing to do.
  - `dropSetupRecord(dataDir: string, id: string): Promise<void>` is `drop()` from `files.ts` (Windows busy retries;
    a file already gone is no failure).

- [ ] **Step 1: Write the failing tests** in `store.spec.ts`, `describe('ids stored with a machine id')`. Build the
  old store with the code: System default plus two linked Claude folders A and B, one `saveSwitch` (System default →
  A), and `happened` with one `switched` event (from System default, to A) and one `limit` event with
  `account: A`. Then write `accounts-setup/<A>.json` with known bytes, and rewrite every id in the three files to
  `sha256('machine-1:<engine>:<path|default>')[0:16]`, the shape Windows stored. That formula lives only in the spec,
  as stored data. Use `join` and temp folders, so the spec runs on Windows as it is (Verification 5). Spy on
  `console.log`.
  1. `a store written with machine-id ids is read back with the new ones, and its setup record and state follow`.
     After `look()`:
     - `list('claude')` ids are `profileId('claude', 'default')`, `profileId('claude', A)` and `profileId('claude', B)`.
     - `<new A>.json` holds the old bytes, and `<old A>.json` is gone.
     - `switches(now)[0]` is `{ from: new default, to: new A }`, and `list('claude')` has `to`.
     - `events(now)`: `from`, `to` and `account` are the new ids.
     - One `console.log` line, `[accounts] account ids moved · 4` (both engines' System default, A and B). It holds
       no 16-hex id and no path.
  2. `a record already under the new id is kept, and the old one is dropped`: `<new A>.json` is written beforehand
     with other bytes, and those bytes stay.
  3. `a second look finds nothing to do`: a fresh store looks at the end state. No log line, and the three files and
     the `accounts-setup` listing are byte for byte the same.
  4. `it.each` over the states a crash leaves, with `accounts.json` still holding the old ids in each:
     - (a) the new record written, the old one still there;
     - (b) the same, with `accounts-state.json` moved too;
     - (c) the same, with the old record dropped as well.

     A fresh store looks once, and the end state is test 1's, with the log line once.
  5. `two stores looking at once end in the same state`. Two `createAccountStore`s on one folder run
     `Promise.all([a.look(), b.look()])` from the old state. The end state is test 1's: one record under the new id
     with the old bytes, and none under the old one.
  6. `a folder not there at the first look keeps its id, and the look that finds it moves its record` (Review focus 1).
  7. `store.add takes the same step`: `add` on the old store returns an account with the new id, and A's record has
     moved.
- [ ] **Step 2: Run them and see them fail.** Run `cd cli && npx vitest run src/accounts/store.spec.ts -t "machine id"`.
  Expected: the records stay under the old ids, and the state still names them. Commit the red tests.
- [ ] **Step 3: Implement.** The inner `look(draft, engine, adding, moves: Map<string, string>)` records
  `moves.set(folder.id, next)` when `folder.id` isn't `''` and isn't `next`, before it assigns (System default's too).
  The store's `look` and `add` changes call one `moved(moves)` after their looks (in `add`, after the folder is
  found) and before they return, so before `change()` saves `accounts.json`. `moved` runs in this order:
  1. `copySetupRecord(dataDir, old, new)` for each move;
  2. `accounts-state.json`: a `structuredClone(state.read())` with the ids in `switches[].from/to` and
     `events[].account/from/to` mapped, saved with `state.save` (we are already in the store's one line of writes);
  3. `dropSetupRecord(dataDir, old)` for each move;
  4. the one log line, `console.log(\`[accounts] account ids moved · ${moves.size}\`)`.

  The saved `accounts.json` is what commits it. Until it is saved, every look still finds the old ids and does steps
  1-3 again, each a no-op once done. That is why the old record is dropped before the save: a crash after the save
  must leave nothing to find. For two processes, the exclusive publish has one winner, and the other keeps the
  winner's file, which has the same bytes. `unlink` and the atomic renames retry while Windows says a file is busy
  (`files.ts` `drop`, `secureState.ts`).
- [ ] **Step 4: Run them and see them pass.** Run `npx vitest run src/accounts/` and `npm run typecheck`.
- [ ] **Step 5: Commit.**

---

### Task 4: Desktop: one formula, ids as macOS makes them

**Files:**
- Modify: `desktop/lib/usage/usage_account_key.dart` (`swarmProfileId` becomes `accountId`),
  `desktop/lib/state/app_state.dart` (`agentProfiles` ~15385-15408, the `AgentProfile.id` comment ~306),
  `desktop/lib/state/swarm_search.dart` (`_isPaneOwn` ~377, `_filter`'s `currentId` ~2139),
  `desktop/lib/accounts/account_lines.dart` (`agentAccountLabel`, `_folderIds`),
  `desktop/lib/state/swarm_navigation.dart` (`_agentAccount` ~594)
- Create: `desktop/test/account_marks_test.dart`
- Test: `desktop/test/usage_account_key_test.dart`, `desktop/test/history_account_test.dart`. Fixture ids only:
  `desktop/test/agent_change_test.dart`, `desktop/test/accounts_flow_test.dart`,
  `desktop/test/elements_gallery_test.dart`, `desktop/test/models_accounts_test.dart`,
  `desktop/test/workspace_pane_account_test.dart`

**Interfaces (produces):**
- `String accountId(String engine, String pathOrDefault)`. Its comment names the CLI's `profileId`
  (`claudeHomes.ts`) and the shared vector.
- `String? agentAccountLabel(List<EngineAccount> accounts, AccountEngine engine, String? home)`, which drops
  `machineId`. `_folderIds` is keyed `(AccountEngine, String)`.

- [ ] **Step 1: Write the failing tests**
  - `usage_account_key_test.dart`: `an account id is the CLI's: the shared vector`. It reads
    `File('../cli/src/engines/__fixtures__/account-id-vectors.json')`, and each entry's
    `accountId(engine, pathOrDefault)` is its `id`. It replaces the `Swarm profile id` test.
  - `account_marks_test.dart`: import `ProfileConnection` and `fixture` from `agent_change_test.dart`, and `mount` and
    `terminal` from `swarm_screen_test.dart`, as `agent_change_test.dart` imports its own. Group
    `ids as the daemon makes them on macOS and Linux`. The rows carry the vector's ids:
    - Claude: `{94f4…, /home/me, default: true}` and `{0583…, /home/me/.claude-work, Work}`.
    - Codex: `{23e2…, ${homeDir()}/.codex, default: true}`, `{797d…, /home/me/.codex-a, A}` and
      `{b660…, /home/me/.codex-b, B}`.
    - The connection answers `usage_read` with `{'error': 'PROFILE_UNKNOWN'}` for an id no row has, as the daemon
      does, and with Claude's 88% for a Claude row's id. It gives no Codex reading, so the current Codex row's detail
      reads `Current agent`.
    - The machine is `localOnly`.

    The tests in the group:
    - `testWidgets('the & menu marks a Codex agent\'s own account and shows System default\'s usage')`: a Codex agent
      `a0` on `/home/me/.codex-a` with its pane mounted. Tap `pane-agent-control`, as a person does, and pump until the
      rows show. Then:
      - the row `Codex · A` shows `Current agent`, and `Codex · System default` and `Codex · B` don't;
      - `Claude · System default` shows `88% used`;
      - every `usage_read` the connection got names an id one of its rows has.
    - `testWidgets('a Codex agent on System default with no folder is marked')`: `codexHome` is null, and
      `Codex · System default` shows `Current agent`.
  - `history_account_test.dart`: `_account`'s id is `accountId(engine, …)`, the id as the daemon makes it now. The
    existing `History names each agent's account as the account list does` then checks macOS-shaped ids.
  - Fixtures: ids the tests computed with `swarmProfileId('m'|'studio'|on, …)` become `accountId(…)`, including
    `agent_change_test.dart`'s `_roster`, its Codex `newAgents`, and `Codex and default accounts are read by their
    computed ids` (`07f54db4cdffbb30` becomes `23e25eed06d3e1ee`). Literal ids in daemon rows (`71dc…`, `5629…`) stay:
    they are ids as Windows made them before.
- [ ] **Step 2: Run them and see them fail.** Run `cd desktop && flutter test test/account_marks_test.dart`. Expected
  at the base: no `Current agent` on `Codex · A`, and no `88% used` on `Claude · System default` (the Desktop hashes
  with the computer's id). `usage_account_key_test.dart` and `history_account_test.dart` fail on the missing
  `accountId`. Commit the red tests.
- [ ] **Step 3: Implement.** `accountId` replaces `swarmProfileId` at every call site, with the machine id dropped:
  - `app_state.dart`: `defaultId` and the `rowId ?? …` fallback;
  - `swarm_search.dart`: `_isPaneOwn`'s fallback and `currentId`;
  - `account_lines.dart` and its caller in `swarm_navigation.dart`.
- [ ] **Step 4: Run them and see them pass.** Run `flutter test` on the Create and Test files, then `flutter analyze`,
  then `dart format` on the changed files.
- [ ] **Step 5: Commit.**

---

### Task 5: Desktop: System default's own id, and its folder names it

**Files:**
- Modify: `desktop/lib/state/app_state.dart` (`agentProfiles`), `desktop/lib/state/swarm_search.dart` (`_filter`'s
  `currentId`)
- Test: `desktop/test/account_marks_test.dart`, and `desktop/test/agent_change_test.dart` only where an expectation pins
  System default's computed id

**Interfaces:**
- Consumes: `accountId` from Task 4.
- Produces: `AgentProfile.id` for System default is the row's own `id` when the daemon sends one that isn't the
  literal `'default'`. Otherwise it is `accountId(engine, 'default')`.

- [ ] **Step 1: Write the failing tests** in `account_marks_test.dart`.
  - Group `ids as Windows made them before (with a machine id)`. The row ids are `71dc90339553114c` (Claude default),
    `5629f1d572da7cc4` (Work), `07f54db4cdffbb30` (Codex default) and `c2c341dfa9711f1f` (A):
    - `System default's usage is read with its row's id`: a Codex agent on A. Tap `pane-agent-control`.
      `Claude · System default` shows `88% used`, and no `usage_read` names an id no row has.
    - `a Codex agent on System default with no folder is marked`.

    A non-default account's mark with these ids is not tested: an older Windows daemon keeps today's effect until it
    updates (spec, "Mixed versions"; open question 2).
  - In both groups: `a Codex agent on System default that reports System default's folder is marked`. `codexHome` is
    the row's path (`${homeDir()}/.codex`). `Codex · System default` shows `Current agent`, and `Codex · A` doesn't.
  - Review focus 3: `… whose folder is written as Windows writes it is marked`. The row's path and `codexHome` are both
    `C:\Users\me\.codex`.
  - Review focus 4: in `agent_change_test.dart`, `an old CLI: literal default id maps to the default row and reads the
    plain usage` also expects that no `usage_read` sends the profile id `default`.
- [ ] **Step 2: Run them and see them fail.** Run `cd desktop && flutter test test/account_marks_test.dart`.
  Expected: `88% used` is missing with Windows-shaped ids (the read goes out as `94f4…` and gets `PROFILE_UNKNOWN`),
  and the agent that reports System default's folder isn't marked. Commit the red tests.
- [ ] **Step 3: Implement.**
  - `agentProfiles`: System default's `id` is as the Interfaces block says. A non-default row keeps
    `rowId ?? accountId(engine, path)`.
  - `_filter`: the agent's engine's System default is `_agentProfiles[engine]?.where((p) => p.key == 'default').firstOrNull`.
    `currentId` is that profile's `id` (or `accountId(engine, 'default')` with none listed) when the agent's folder is
    null or equals that profile's `path`. Otherwise it is `accountId(engine, folder)`.
- [ ] **Step 4: Run them and see them pass.** Run `flutter test test/account_marks_test.dart
  test/agent_change_test.dart test/history_account_test.dart`, then `flutter analyze` and `dart format`.
- [ ] **Step 5: Commit.**

---

### Task 6: Phone: one formula, Find names the account

**Files:**
- Modify: `mobile/lib/accounts/accounts_models.dart` (`swarmProfileId` becomes `accountId`, ~341-347),
  `mobile/lib/accounts/account_lines.dart` (`agentAccountLabel`, `_folderIds`, ~83-108),
  `mobile/lib/phone/phone_search_catalog.dart` (`_agentAccount`, ~138-152)
- Test: `mobile/test/account_lines_test.dart`, `mobile/test/phone_search_account_test.dart`

**Interfaces (produces):** `String accountId(String engine, String pathOrDefault)` and
`String? agentAccountLabel(List<EngineAccount> accounts, AccountEngine engine, String? home)`, as in Task 4.

- [ ] **Step 1: Write the failing tests**
  - `account_lines_test.dart`: `an account id is the CLI's: the shared vector`. It reads
    `File('../cli/src/engines/__fixtures__/account-id-vectors.json')` as Task 4 does, and replaces the
    `swarmProfileId` test.
  - `phone_search_account_test.dart`: the ids become the daemon's as on macOS:
    - `_mDefault` and `_nDefault` are both `94f419e212902b56`;
    - `_workId` is `05835171fd043574`;
    - `_mailId` is `c2b98d2373209e57`.

    The comment above them states the formula. `Find names each harness's account…` then expects `alpha` as
    `Mac Studio:site · Work`.
- [ ] **Step 2: Run them and see them fail.** Run `cd mobile && flutter test test/phone_search_account_test.dart`.
  Expected at the base: `alpha` reads `· System default`. `account_lines_test.dart` fails on the missing `accountId`.
  Commit the red tests.
- [ ] **Step 3: Implement** the Interfaces block and update the one caller.
- [ ] **Step 4: Run them and see them pass.** Run the two files, then `flutter analyze` and `dart format`.
- [ ] **Step 5: Commit.**

---

## Verification

No check touches production or a real person's account. None needs the user themselves.

1. **PR CI.** One automatic run, never another. It covers:
   - the CLI unit specs;
   - `desktop-tests` (six Linux shards with `flutter analyze` and the format check);
   - `mobile-checks`;
   - the cross-read scan (the Dart tests read the vector under the declared `cli/src/engines/`).
2. **Local gates (Tester02, Mac Studio).** Run `python3 scripts/local-checks.py --run` from a clean worktree at the
   final head. The receipt goes in the PR body.
   - It must select `cli-core` (`npm run test:core`): `lib/claudeHomes.ts` is in `architecture.coreFiles.txt`,
     `src/services/` changes, and core specs change.
   - It must not select `desktop-macos`: no `desktop/macos/`, `mac_*.dart`, `macos*.dart` or pubspec change.
   - Run whatever else it selects.
   - Use a Node inside `cli/package.json`'s `engines.node`.
3. **Windows accounts on GitHub.** The services there run in the core's process, so this is where ids change.
   - If the PR's automatic run selected `windows-e2e`, that run is the evidence.
   - Otherwise, start **Actions → Windows → Run workflow** once on the branch (`release` off). It runs the Windows CLI
     specs and `accountsWindows.e2e.ts` and `accountSwitchWindows.e2e.ts`: a daemon in a throwaway profile, signed out,
     its URLs local, with fake engines. Expected: green; the accounts are added, switched and removed with the new ids.
4. **Linux end to end on GitHub.** After 3 ends (one heavy workflow at a time), start **Actions → CLI end to end → Run
   workflow** once on the branch. `cli/e2e/accounts.e2e.ts` runs in the edge host and in the core's process
   (`HARNESSD_SERVICES=none`, as on Windows); `accountsEdge` and the switch files run as well. Expected: green.
5. **The Windows re-key on the Dell x64** (Tester; `ssh DELL@172.168.20.15`; one tester at a time; no reboot, no real
   accounts; temporary changes restored). Everything lives under one slot folder,
   `%TEMP%\r5962-<slot>\`: a clone at the base (`eb24791f32`) and one at the head, each with `npm ci` in `cli/`;
   a throwaway home (`USERPROFILE`/`HOME`); and `ADAPTER_DATA_DIR`, `HARNESS_AUTH_DIR` and `ADAPTER_COMPUTER_ID_FILE`.
   The scripts are the tester's own, kept in the slot folder and never committed.
   - a. **Specs on NTFS.** In the head clone, run `npx vitest run src/accounts/store.spec.ts`. Expected: pass,
     the re-key cases included.
   - b. **Real-shaped data** (open question 3). With the base clone's own code, in the throwaway home:
     - a fake System default `.claude` with `settings.json`, `CLAUDE.md` and one skill;
     - a store with `machineId: 'dell-<slot>'`;
     - two Harness-made Claude folders under the home's Harness `claude-profiles`, linked and `store.add`ed;
     - `prepareSetup` run for each, which writes `accounts-setup/<old id>.json`;
     - one `saveSwitch` (System default → account 1) and one `switched` event.

     Copy the data folder aside. Each run below starts from a fresh copy.
   - c. **Two processes at once.** With the head clone, start two `node` processes together on one copy, each running
     `createAccountStore(dataDir, deps).look()`. Expected:
     - `accounts.json` holds the new ids;
     - `accounts-setup` holds `<new id>.json` for both accounts with the old bytes (compare hashes), and no
       `<old id>.json`;
     - `accounts-state.json`'s switch and event name the new ids;
     - each process prints at most one `[accounts] account ids moved · 4`, with no id or path.
   - d. **A third run** on that copy prints nothing, and a hash of the whole data folder is unchanged.
   - e. **The record still applies.** Run head `prepareSetup` for account 1. Expected: `changed: 0`, so its setup
     still carries.

   Clean up the slot folder by its exact path.
6. **The Mac repro rig, optional** (MacbookPro, fake engines). Rerun at the head the scripts in
   `/private/tmp/claude-502/s/299527630230/scratchpad/r5962/`:
   - `stack5962.mts`: a real local backend (in-memory Mongo and Redis, an SSO stand-in), test account `ada5962`, an
     isolated daemon under its master;
   - `rpc5962.mts`;
   - `rows5962.mjs`, with the debug Desktop under its own app id.

   Expected:
   - `usage_read` with the Desktop's System default id answers usage, not `PROFILE_UNKNOWN`;
   - in the `&` rows, System default's `usedPercent` is set, and the Codex agent on account 1 has its row marked;
   - the row of a Claude agent in account 1's folder names account 1.

   A reboot clears the scratchpad. If the scripts are gone, report this check not run.

**Platforms.** The CLI on macOS and Linux (CI, `cli-core`, check 4) and on Windows (checks 3 and 5). The Desktop's
change is platform-free Dart: `desktop-tests` on Linux runs it, with ids as macOS makes them and as Windows made them.
The phone: `mobile-checks`.

**Proposal** (its own pull request, not this plan): add `cli/src/accounts/store.spec.ts` to `WINDOWS_SPECS` in
`scripts/ci-plan.py`, so the re-key specs run on Windows for later pull requests. Make it once check 5a passes whole.
It is a `scripts/` change, so it needs two security reviews and the PM's hand merge.

**Noted, not in scope:** when the accounts service left the core (CLI 0.7.75), macOS and Linux ids changed with no
move. A setup record made before then may still sit under its old name.

## Open questions

1. Three specs under `cli/src/core/agents/` call `linkClaudeProfile(path, 'machine-1')`: `restartHome.spec.ts:157`,
   `restoreLaunch.spec.ts:416` and `restart.spec.ts:1152`. Dropping the parameter edits those three test lines, and no
   core code. Is that within "no `cli/src/core/` change"? The other way is to leave an unused parameter in place.
2. Desktop tests with ids as Windows made them before: the plan checks System default (its usage and its mark). A
   non-default account's mark, and the row that names it, stay wrong next to a Windows daemon not yet updated (spec,
   "Mixed versions"). Is that the intended scope?
3. The Dell's "real-shaped `accounts-setup` folder": the plan makes it in the throwaway home with the base build's own
   setup code, and copies no one's Harness folder. Is that what was meant?
