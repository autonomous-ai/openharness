# Codex profile discovery leaves the daemon's thread (#5388) Implementation Plan

> **For agentic workers:** run this plan as [phases.md phase 3](../joining/phases.md): a queue of tasks, each in its
> own worktree from the branch head, its failing test committed before its code. Steps use checkbox (`- [ ]`) syntax.

**Goal:** No Codex profile discovery runs on a daemon process's event loop. Every caller awaits a listing that answers
within 3 s of its start, marked incomplete when cut off. One scan per home runs at a time, at most 2 across homes, and
connectors never take a profile away on a cut-off listing.

**Architecture:** `lib/codexProfileDiscovery.ts` reads through an injectable `fs/promises`, one call at a time, raced
against a 3 s timer. Module state shares the scan under way per key and caps scans in flight at 2. `listCodexProfiles`
and `profileHome` become async and carry `complete`. `usage_read` and `codex_profiles_list` await them. Connectors
await the listing before the vault's lock, never inside it, and treat a cut-off listing as "unknown": no write, no
release.

**Tech Stack:** TypeScript (Node 22.15+, ESM), `node:fs/promises`, vitest 4 (`vi.useFakeTimers`, `vi.mock`). No new
dependency.

**Spec:** [2026-12-15-codex-discovery-async-design.md](2026-12-15-codex-discovery-async-design.md). The spec is the
authority. Executors read both. Line numbers are this checkout's (`11cca97afe`). Every path is under `cli/` unless it
says otherwise.

## Decisions (the brief; not reopened)

- Discovery is async (`fs/promises`) with a real 3 s bound: a timer race. A cut-off listing is `complete: false`, with
  one log line of counts only.
- One scan per key at a time. Callers share the scan under way. A scan cut off at the bound is not restarted until it
  settles.
- At most 2 scans in flight across all keys. A scan stuck past its bound counts until it settles. An ask beyond the cap
  starts none and gets the newest listing that key has had, or an empty one, marked incomplete.
- Connectors, answer A: `sync`, `syncProfileHome`, `finish` and `apply` are async and await the listing before the
  vault's lock. The lock is never held across an await. The locked work stays as today.
- Never release on a cut-off listing, with a test.
- The scan's key is only what discovery reads, compared by value.
- Connectors list only when `projections.json` has a `codex:` key (a peek without the lock). Under the lock, a
  `codex:` key with no listing counts as incomplete.
- A launch on a folder missing from a cut-off listing behaves as today, plus one log line.
- `syncProfileHome`'s lock wait is `min(3 s, 4.5 s − the listing's time)`.
- Out of scope: Claude's listing (`listClaudeProfiles`), `readLinkedPaths`, `resolveCodexProfilePath`, and every file
  under `src/core/` (`core/connectorsLink.ts` included).
- Tests: 10 asks during a stall start one scan, and a test covers the cap. The service-level red test is in
  `usage.spec.ts`.

## Global Constraints

- **Commands:** every command runs from the task worktree's `cli/`, prefixed
  `PATH=$HOME/.harness/runtime/node-v24.22.2-darwin-arm64/bin:$PATH HARNESS_TEST_WORKERS=4`. The tasks below leave the
  prefix out.
- **Values from the spec:** bound `TIMEOUT_MS = 3_000`, started at the scan's start. At most 2 scans in flight. The
  connectors' cache stays 30 s. The launch's lock wait is `Math.min(3_000, 4_500 - listingMs)`. Read cap
  `MAX_FILE_BYTES` (64 KiB), `MAX_FILES` 256, `MAX_ENTRIES` 512, `MAX_DEPTH` 4 and 24 bin folders all stay.
- **Log lines, exact text:** `[codex-profiles] discovery stopped at its 3 s bound after ${folders} folders and ${files}
  files` and `[connections] profile home not listed in time; launched with what its config holds`. Counts and fixed
  words only, never a path (`src/architecture.failureLogs.spec.ts` checks it). A log in a catch binds the error and
  prints `errorKind(error)`.
- **One fs call in flight per scan.** Calls stay sequential (no `Promise.all` over entries), so a stuck scan holds one
  of libuv's 4 threadpool threads. The cap rests on this.
- **One way:** the sync discovery and the sync `listCodexProfiles` go. No sync fallback. No option or flag.
- **The core loads no new file:** `src/architecture.coreFiles.txt` stays as it is. Discovery, codexProfiles,
  claudeProfiles and connectors are not in it, and nothing in `src/core/` changes.
- **Tests:** no fixed sleeps or real waits. Use `vi.useFakeTimers()` and `vi.advanceTimersByTimeAsync`, then
  `vi.useRealTimers()` in `afterEach`. No test reads the runner's home or PATH. A test that stalls a read resets
  discovery afterwards.
- **Every async call is awaited inside its `try`,** or `.catch`ed. Nothing lints for floating promises here. An
  un-awaited `try { sync(…) } catch` loses its catch, and the rejection escapes.
- **Comments say why,** naming #5388 and the measurement (one `readSync` stalled 12 s, and a 100 ms timer fired at
  12,012 ms).
- **Release:** the CLI ships at once after the merge (PM). Nothing is stored or synced. The wire is unchanged
  (`codex_profiles_list` does not send `complete`).
- **Commits:** a red-test commit, then the code commit (phases.md phase 3). Both end with the two trailers below.
  `git add` names each file, and the commit's file list is checked. The code commit passes `npm run typecheck` and the
  task's specs. The red commit fails its new tests as stated. It may fail typecheck only where a test names an
  interface the task adds.

  ```
  Harness-Agent: Builder11 (builder, Claude Code, tab Leader)
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

## Code facts the spec did not have

1. **Today `sync` lists Codex profiles inside the vault's lock.** `project` runs `recordedProfiles` in `locked`'s
   callback (`lib/connectors/agents.ts:351-353`). That reaches `profileAgent` → `codexProfileFolders` →
   `listCodexProfiles` (`:328`, `:314`, `:290`). Taking the listing out of the lock is new behavior, and Task 1's red
   test shows it.
2. **`addApiKey` is synchronous and calls `finish`** (`lib/connectors/connect.ts:120-129`). So it becomes async too.
   Its callers are `command.ts:128` (async) and `services/connectors.ts:284` (inside the async `answer`). Its tests
   assert sync throws (`connectors.spec.ts:297-299`) and become `await expect(…).rejects.toThrow(…)`.
3. **`services/*.ts` are held at 100% per file** by `npm run test:core`. Every new callback in
   `services/connectors.ts` needs a spec that runs it. Today's specs reach both new paths. The failed-save `.catch` runs
   in "says so when the port it moved to cannot be saved". The launch's catch runs in the `a-file/profile` case
   (`services/connectors.spec.ts:265`).
4. **`locked()` busy-waits on `Date.now()`** (`lib/connectors/store.ts:130-144`, `Atomics.wait` 50 ms). Under fake
   timers a held lock never times out. Fake-timer tests leave the lock free and read the wait from a spy on `locked`.
5. **Module state per spec file:** `codexProfiles.test.ts` and `claudeProfiles.test.ts` reload modules for each test
   (`vi.resetModules`), so discovery starts fresh there. `codexProfileDiscovery.test.ts`, `usage.spec.ts` and
   `agents.spec.ts` keep one module per file and must call `resetDiscoveryForTests()` after a stall.
6. **Which gates run which spec:** `test:core` runs `services/*.spec.ts` and `architecture.coreSpecs.txt`. That list
   holds `codexProfileDiscovery.test.ts`, `codexProfiles.test.ts`, `claudeProfiles.test.ts`, `connectors.spec.ts` and
   `mcpShim.spec.ts`, but not `agents.spec.ts`, `rest.spec.ts` or `vaultSync.spec.ts`. CI's `cli-tests` shards run all
   of them on Linux. No spec this plan changes is in `scripts/ci-plan.py` `WINDOWS_SPECS`, so Windows CI runs none of
   them.
7. **No new spec should guard a listed core file.** The new mocks and imports (`node:fs/promises`,
   `../codexProfiles.js`, `./store.js`, `../codexProfileDiscovery.js`) name no file of `architecture.coreFiles.txt`. So
   `architecture.coreSpecs.txt` should not change. `src/testing/coreSpecs.spec.ts` confirms it.

## Review Focus

The five failure modes the spec implies that the tests above would not catch. Each line's test goes in the task that
owns the code.

1. **More than one read in flight per scan.** A stuck scan would then hold several threadpool threads, and the cap of
   2 would no longer protect the pool. Task 2: "keeps one read in flight at a time".
2. **A bound timer left armed after a scan that finished first.** It keeps a short-lived process (`harness connections
   sync`) alive for up to 3 s. Task 2: "a scan that ends before its bound leaves no timer behind".
3. **A file that changes between its stat and its read.** One grows past 64 KiB, or one fails to read after its open
   (a device that slips past the stat). The read stays capped and the handle is closed. Task 2: "skips a file that grew
   past the cap after its stat" and "closes a file whose read fails".
4. **Keys by value.** Equal environments in distinct objects, or ones that differ only in a variable discovery never
   reads (`TERM`), share one scan. One that differs in an absolute-path variable (which a shell file may reference)
   does not. Task 3, inside the 10-asks test.
5. **A connectors call made async without `await` inside its `try`.** Its rejection escapes as unhandled, and the
   connections' own handling is lost. Task 1: the cases named in code fact 3, plus "starts anyway when its folder cannot
   be trusted" (`services/connectors.spec.ts:553`), must stay green with the new code.

## File map

| File | Change | Tasks |
|---|---|---|
| `src/lib/codexProfileDiscovery.ts` | async reads through `deps.fs`, the bound, `complete`, the log line; then the shared scans and the cap | 2, 3 |
| `src/lib/codexProfiles.ts` | `listCodexProfiles` async, `{ profiles, complete }` | 2 |
| `src/lib/claudeProfiles.ts` | `profileHome` async | 2 |
| `src/services/usage.ts` | `UsageDeps.profiles`, `readerOf` and `usage_read` await | 2 |
| `src/services/models.ts` | `codex_profiles_list` awaits | 2 |
| `src/lib/connectors/agents.ts` | the listing before the lock and the async API, then the cut-off rules and the lock wait | 1, 2, 4 |
| `src/lib/connectors/connect.ts`, `vaultSync.ts`, `command.ts`, `src/services/connectors.ts` | await `sync` and `finish` | 1 |
| Specs | `codexProfileDiscovery.test.ts`, `codexProfiles.test.ts`, `claudeProfiles.test.ts`, `services/usage.spec.ts`, `services/models.spec.ts`, `connectors/agents.spec.ts`, `connectors/connectors.spec.ts`, `connectors/mcpShim.spec.ts`, `connectors/rest.spec.ts` | 1-4 |

**Queue:** Task 1 → Task 2 → Task 3 → Task 4, one at a time. Each shares a file with the next (`agents.ts`, the
discovery module, `agents.spec.ts`), so none can run beside another.

---

### Task 1: Connectors take the Codex listing before the vault's lock, and their API is async

**Files:**
- Modify: `src/lib/connectors/agents.ts:283-400`. Affected: `codexProfileFolders`, `profileAgent`,
  `recordedProfiles`, `sync` and `syncProfileHome`.
- Modify: `src/lib/connectors/connect.ts:19-29, 52-56, 109, 120-129`
- Modify: `src/lib/connectors/vaultSync.ts:148-162, 256`
- Modify: `src/lib/connectors/command.ts:65, 128, 133`
- Modify: `src/services/connectors.ts:199-224`
- Test: `src/lib/connectors/agents.spec.ts` (2 new cases, plus `await` at `:45, 54, 66, 75, 83`)
- Test (await only): `src/lib/connectors/connectors.spec.ts`. The `finish` calls at `:60, 74, 143, 304, 531`; the
  `addApiKey` calls at `:294, 297-299, 303, 339`; the `sync` calls at `:296, 322, 361, 375, 418, 422, 427, 475, 489,
  509`; and the `syncProfileHome` calls at `:391, 403, 414-416, 436, 440, 451, 457, 461, 469-470, 496-498`. Make the
  enclosing `it` callbacks async.
- Test (await only): `src/lib/connectors/mcpShim.spec.ts:103, 207, 226, 241, 415, 462` (`:241` awaits inside its
  `try`) and `src/lib/connectors/rest.spec.ts:286`.

**Interfaces:**
- Produces: `sync(vault: Store, env?: NodeJS.ProcessEnv, list?: Agent[], platform?: NodeJS.Platform):
  Promise<Record<string, string[]>>`.
- Produces: `syncProfileHome(vault: Store, engine: 'claude' | 'codex', folder: string, env?: NodeJS.ProcessEnv):
  Promise<string[]>`.
- Produces: `finish(...): Promise<void>`, `addApiKey(...): Promise<Record<string, unknown>>` and `apply(vault, snapshot,
  env?): Promise<void>` (vaultSync).
- Produces (internal to `agents.ts`): `codexProfileFolders(env): Promise<Set<string>>` and `profileAgent(engine, folder,
  env): Agent | null`. The latter has no `listed` parameter: the Codex listing check moves to its two callers.
- Produces (internal): `recordedProfiles(record, env, codex: Set<string> | null)`, where `null` means no listing was
  taken.

- [ ] **Step 1: Write the failing tests** in `agents.spec.ts`.
  - **Spy on the listing.** Use a hoisted `listing = { calls: 0, underLock: [] as boolean[], root: '' }` and a
    pass-through `vi.mock('../codexProfiles.js')`. Its `listCodexProfiles` records
    `existsSync(join(listing.root, '.lock'))`, then calls the real one.
  - **Setup.** Add `beforeEach(() => resetProfileCache())` and reset `listing`.
  - **Test `lists Codex profiles before taking the vault's lock, and only when a Codex profile home is recorded`.**
    - Run `await sync(vault, env, undefined, 'darwin')` with nothing recorded. Expect `listing.calls` to be `0`.
    - Make `join(home, 'codex-work')` with a `config.toml`. `writePrivate` a `projections.json` of
      `{ ['codex:' + folder]: [] }`.
    - Sync again. Expect `listing.underLock` toEqual `[false]`.
  - **Test `leaves a Codex home recorded after its look at the record as it is: no listing, no write, no release`.**
    - Make `folder = join(home, 'elsewhere')`. Its `config.toml` holds `model = "x"` and a `[mcp_servers.linear]`
      table.
    - Spy on `vault.file`. Its first `'projections.json'` read writes `{ ['codex:' + folder]: ['linear'] }` to disk
      (the other writer) and returns `{}`. Every other read calls the real `vault.file`.
    - Run `await sync(vault, env, undefined, 'darwin')`.
    - Expect the `config.toml` unchanged and `listing.calls` to be `0`. After `mockRestore()`, expect
      `vault.file('projections.json')` toMatchObject the record.

- [ ] **Step 2: Run them and see them fail**
  - Run: `npx vitest run src/lib/connectors/agents.spec.ts -t "before taking the vault's lock|after its look at the record"`
  - Expected: 2 failures. The first is `expected [ true ] to deeply equal [ false ]` (the listing runs under the lock).
    The second is `expected {} to match object { 'codex:…/elsewhere': [ 'linear' ] }`: today's single read under the
    lock writes the record away.
  - Commit the red test (`git add src/lib/connectors/agents.spec.ts`).

- [ ] **Step 3: Implement in `agents.ts`.**
  - `profileAgent` drops `listed`. `codexProfileFolders` becomes async with its body and cache unchanged.
  - **`sync`:** unless `list` is given, peek `vault.file('projections.json')` without the lock. If a key starts with
    `codex:`, `await codexProfileFolders(env)` first. Then call `project` exactly as today, passing the listing (or
    `null`) to `recordedProfiles`.
  - **`recordedProfiles` for a `codex:` key** whose folder exists and has a `profileAgent`:
    - in the listing: `agents`;
    - listing non-null but missing the folder: `release` and `gone`, as today;
    - listing `null`: neither. It stays recorded.

    `claude:` keys, gone folders and the default home are unchanged.
  - **`syncProfileHome`:** run `profileAgent` first (so the default home and a relative path never list). Then, for
    `codex` only, `await codexProfileFolders(env)` and return `[]` unless it has `real(folder)`. Then `mkdirSync` for
    `claude`, and `project` with `3_000` as today.
  - Write the why-comment once, above `sync`. Discovery reads shell files and can take seconds, and the lock is every
    writer's, so it is taken after the listing and never across an await (#5388).

- [ ] **Step 4: Make the callers await.**
  - `connect.ts`:
    - `finish` becomes async with `try { await sync(vault, env) } catch {}`. `disconnect` does the same.
    - `Flows.start`'s success callback becomes `async (token) => { await finish(…); record.state = 'connected' }`.
    - `addCustom` does `await finish(…)`. `addApiKey` becomes async and awaits `finish`.
  - `vaultSync.ts`: `apply` becomes async. Its locked block is unchanged, then `try { await sync(vault, env) } catch
    {}`. `exchange` does `await apply(…)`.
  - `command.ts`: `await finish(…)`, `await addApiKey(…)` and `await sync(vault)`.
  - `services/connectors.ts`:
    - **Moved port:** `void (async () => { saveBridgePort(vault, port); await sync(vault, env) })().catch((error:
      unknown) => console.warn(<today's "could not save the bridge's new port" line>))`.
    - **Start and Refresh:** `syncAgents` is `(): void => { void sync(vault, env).catch(() => {}) }`, silent as today.
    - **The port:** `return await syncProfileHome(…)` inside its `try`.
  - Update the specs listed under **Files** (await only; what each checks is unchanged).

- [ ] **Step 5: Run green**
  - Run: `npx vitest run src/lib/connectors/agents.spec.ts src/lib/connectors/connectors.spec.ts src/lib/connectors/mcpShim.spec.ts src/lib/connectors/rest.spec.ts src/lib/connectors/vaultSync.spec.ts src/services/connectors.spec.ts src/architecture.failureLogs.spec.ts`
    → all pass.
  - Run: `npm run typecheck` → exit 0.
  - Run: `npx vitest run src/services/connectors.spec.ts --coverage.enabled --coverage.provider=v8 --coverage.include=src/services/connectors.ts --coverage.reporter=text`
    → no uncovered line among the lines this task changed.

- [ ] **Step 6: Commit** `git add` the 9 files above. Red, then code:

  ```
  Connectors: red test: the Codex listing is taken before the vault's lock (#5388)

  Harness-Agent: Builder11 (builder, Claude Code, tab Leader)
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
  ```
  Connectors list Codex profiles before the vault's lock; sync, finish and apply are async (#5388)

  Harness-Agent: Builder11 (builder, Claude Code, tab Leader)
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task 2: Discovery reads with `fs/promises` and answers at a real 3 s bound; every caller awaits it

**Files:**
- Modify: `src/lib/codexProfileDiscovery.ts` (whole file; the parser `shellCommands` and `literal` are unchanged)
- Modify: `src/lib/codexProfiles.ts:195-227`, `src/lib/claudeProfiles.ts:59-71`
- Modify: `src/services/usage.ts:39-49, 76-83, 108-125`, `src/services/models.ts:416-428`
- Modify: `src/lib/connectors/agents.ts`, the one line in `codexProfileFolders` (`.profiles`)
- Test: `src/services/usage.spec.ts`. Add the red test, a `node:fs/promises` mock, `profiles` in `usage()` (`:46-49`)
  and in the hand-built deps (`:363`).
- Test: `src/lib/codexProfileDiscovery.test.ts`. Add new cases. Every existing case awaits and reads `.paths`
  (`:36-230`).
- Test (await only): `src/lib/codexProfiles.test.ts:174, 177, 194, 203, 210, 217, 228, 237, 246`. Each reads
  `(await listCodexProfiles(…)).profiles`.
- Test (await only): `src/lib/claudeProfiles.test.ts:254-260, 268, 282, 290`.
- Test: `src/services/models.spec.ts:91`. The mock becomes `vi.fn(async (observed) => ({ profiles: …, complete: true
  }))`. `:868` stays a sync throw, which the awaited `try` still catches.

**Interfaces:**
- Consumes: Task 1's async `codexProfileFolders`.
- Produces in `codexProfileDiscovery.ts`:
  - `DiscoveryFs { readdir(path: string): Promise<string[]>; stat(path: string): Promise<{ isFile(): boolean; size:
    number; mode: number }>; realpath(path: string): Promise<string>; access(path: string): Promise<void>; open(path:
    string, flags: 'r'): Promise<DiscoveryFile> }`;
  - `DiscoveryFile { read(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead:
    number }>; close(): Promise<void> }`;
  - `DiscoveryDeps { fs: DiscoveryFs }`;
  - `DiscoveredProfiles { paths: Set<string>; complete: boolean; read: { folders: number; files: number } }`;
  - `discoverCodexProfiles(options: CodexProfileDiscoveryOptions, deps?: DiscoveryDeps): Promise<DiscoveredProfiles>`.
    The default `deps.fs` is the named exports of `node:fs/promises`. Import from that exact specifier; the specs mock
    it.
- Produces: `listCodexProfiles(observedPaths?, discoveryOptions?): Promise<CodexProfileList>`, with `CodexProfileList
  { profiles: CodexProfile[]; complete: boolean }`.
- Produces: `profileHome(engine, id, machineId, options?): Promise<string | 'default' | null>`.
- Produces: `UsageDeps.profiles: { home?: string; environment?: NodeJS.ProcessEnv }`. Production passes `{}` (this
  machine); a spec passes an empty home.

- [ ] **Step 1: Write the failing tests.**
  - **`usage.spec.ts` setup.**
    - Add a hoisted `fsGate = { hold: null as Promise<void> | null, calls: 0 }` and a pass-through
      `vi.mock('node:fs/promises')`. Its `readdir`, `stat`, `realpath`, `access` and `open` count `fsGate.calls`,
      await `fsGate.hold` when set, then call the real one.
    - In `beforeEach`, make an empty `emptyHome` under `dataDir`. `usage()` passes `profiles: { home: emptyHome,
      environment: { PATH: '' } }`.
    - In `afterEach`, run `vi.useRealTimers()`, then `fsGate.hold = null` and `fsGate.calls = 0`.
  - **Test `usage_read for an unknown Codex id answers PROFILE_UNKNOWN at discovery's 3 s bound while a read never
    returns, and a timer due meanwhile fires on time (#5388)`.**
    - Arrange: `vi.useFakeTimers()` and `fsGate.hold = new Promise(() => {})`. Start
      `setTimeout(tick, 100)`, then ask `{ profile: { engine: 'codex', id: 'f'.repeat(16) } }` and store the answer in
      `said` (initially `'pending'`).
    - After `advanceTimersByTimeAsync(100)`: `tick` has been called once, `said` is `'pending'`, and `fsGate.calls >
      0`.
    - After `advanceTimersByTimeAsync(2_900)`: `said` equals `{ error: 'PROFILE_UNKNOWN' }`.
  - **`codexProfileDiscovery.test.ts` fake fs.** Build an in-memory `DiscoveryFs`:
    - folders map to names, files to text with a mode;
    - any path can be held until a promise settles;
    - it records the readdir paths, the opens and closes, and the most calls ever in flight;
    - everything else rejects with `ENOENT`.
  - **Test `answers at its 3 s bound with what it found, marked incomplete, and says so in one line of counts`.**
    - Arrange: home `/h` lists `.codex`, `/h/.codex/config.toml` exists, and `/h/.config` is held forever. Use fake
      timers and spy on `console.warn`.
    - At 2,999 ms there is no answer.
    - At 3,000 ms the answer is `{ paths: new Set(['/h/.codex']), complete: false, read: { folders: 2, files: 0 } }`.
    - `warn.mock.calls` is `[['[codex-profiles] discovery stopped at its 3 s bound after 2 folders and 0 files']]`.
  - **Test `keeps one read in flight at a time`.** Home `/h` lists 5 `.codex*` folders, each with a `config.toml`. The
    max in flight is 1.
  - **Test `a scan that ends before its bound leaves no timer behind`.** Under fake timers, after `await
    discoverCodexProfiles(...)`, `vi.getTimerCount()` is 0.
  - **Test `skips a file that grew past the cap after its stat`.** `/h/.zshrc` stats as 10 bytes, but `read` reports
    `65_537` bytes. Its `export CODEX_HOME=/x` is not taken. A normal-size `/h/.profile` with `export
    CODEX_HOME=/y` is taken.
  - **Test `closes a file whose read fails`.** The `read` of `/h/.zshrc` rejects. Its handle is closed once, and the
    scan goes on.
  - Build fake paths with `join`, as the scan does, so the fake's keys match the paths it is asked for.

- [ ] **Step 2: Run them and see them fail**
  - Run: `npx vitest run src/services/usage.spec.ts src/lib/codexProfileDiscovery.test.ts -t "3 s bound|one read in flight|grew past the cap|closes a file"`
  - Expected failures:
    - the usage case: `expected { error: 'PROFILE_UNKNOWN' } to be 'pending'` (it answers at once, without the stalled
      read);
    - the bound case: today discovery answers synchronously, from real disk, ignoring the injected fs (written with
      `.then`, it fails as `….then is not a function`);
    - one-in-flight: `expected 0 to be 1`;
    - grew-past-the-cap: no `/y`;
    - closes-a-file: close never called.
  - The no-timer case passes today: it is a guard.
  - Commit the red tests (`git add` the two specs).

- [ ] **Step 3: Rewrite the scan in `codexProfileDiscovery.ts`.**
  - **Async methods.** `CodexProfileDiscovery` takes a `DiscoveryFs`. `scan`, `entries`, `conventionalHomes`,
    `readShell` and `readCommands` become async, each fs call awaited in turn:
    - `existsSync(config.toml)` becomes `access`;
    - `statSync` becomes `stat`, `realpathSync` becomes `realpath`;
    - `openSync`/`readSync`/`closeSync` become `open`, `handle.read(buffer, 0, MAX_FILE_BYTES + 1, 0)`, and
      `handle.close()` in `finally`.
  - **What stays.** The stat-then-open order, the read cap, the regular-file and execute-bit checks and `visited`
    stay. `timedOut()` and its `Date.now()` deadline stay.
  - **Read counts.** `read.folders` counts readdir calls made, and `read.files` counts files opened.
  - **The race.** `discoverCodexProfiles` races `scan()` against `setTimeout(TIMEOUT_MS)`, started with the scan.
    - The timer's callback marks the scan stopped, so the scan's `timedOut()` answers true once its stuck call
      returns, and it resolves the race.
    - When the scan wins, clear the timer. `unref()` it either way.
  - **The answer.** It is a copy of `paths` with the read counts. `complete` is false when the scan was stopped for
    time, by the timer or by its own `timedOut()`. Then log the line once. Hitting `MAX_FILES` or `MAX_ENTRIES` is
    still complete.
  - **A scan that throws** (none should: every fs call catches its own error) answers what it found, `complete:
    false`, and logs `[codex-profiles] discovery stopped: ${errorKind(error)}`. see answered question 6.
  - **Header comment.** Rewrite it to say why: the 12 s stalled `readSync` and the blocked timer (#5388).

- [ ] **Step 4: Make the callers await.**
  - `listCodexProfiles` is async and awaits discovery. Keep its `try/catch`: a rejected discovery still lists the linked
    and observed folders, with `complete: false`. Return `{ profiles, complete }`.
  - `profileHome` is async. It does `(await listCodexProfiles([], discovery)).profiles.find(…)`. The engine check and
    `namesDefaultAccount` stay before any listing.
  - **`usage.ts`:**
    - add `UsageDeps.profiles`, with `DEPS.profiles = {}`;
    - `readerOf(core, engine, id, profiles)` becomes async and passes `profiles` as `profileHome`'s options;
    - the `usage_read` handler becomes async and does `const found = await readerOf(…)`.
  - **`models.ts`:** the `codex_profiles_list` handler becomes async, with `const { profiles } = await
    listCodexProfiles(observed)` inside its `try`.
  - **`agents.ts`:** `codexProfileFolders` maps `(await listCodexProfiles(…)).profiles`. Task 4 uses `complete`.
  - Update the existing specs listed under **Files**.

- [ ] **Step 5: Run green**
  - Run: `npx vitest run src/lib/codexProfileDiscovery.test.ts src/lib/codexProfiles.test.ts src/lib/claudeProfiles.test.ts src/services/usage.spec.ts src/services/models.spec.ts src/lib/connectors/agents.spec.ts src/lib/connectors/connectors.spec.ts src/architecture.spec.ts src/architecture.failureLogs.spec.ts src/testing/coreSpecs.spec.ts`
    → all pass.
  - Run: `npm run typecheck` → exit 0.
  - Run: `npx vitest run src/services/usage.spec.ts src/services/models.spec.ts --coverage.enabled --coverage.provider=v8 --coverage.include=src/services/usage.ts --coverage.include=src/services/models.ts --coverage.reporter=text`
    → no uncovered line among the lines this task changed.

- [ ] **Step 6: Commit** `git add` the 11 files above. Red, then code:

  ```
  Codex discovery: red test: usage_read answers at the 3 s bound while a read stalls (#5388)

  Harness-Agent: Builder11 (builder, Claude Code, tab Leader)
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
  ```
  Codex profile discovery reads with fs/promises and answers at a real 3 s bound (#5388)

  Harness-Agent: Builder11 (builder, Claude Code, tab Leader)
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task 3: One scan per key, shared by its asks; at most 2 scans in flight

**Files:**
- Modify: `src/lib/codexProfileDiscovery.ts`
- Test: `src/lib/codexProfileDiscovery.test.ts` (new cases; `afterEach(resetDiscoveryForTests)`)
- Test: `src/services/usage.spec.ts` (`afterEach` also calls `resetDiscoveryForTests()`: Task 2's red test leaves a
  scan stuck)

**Interfaces:**
- Consumes: Task 2's `discoverCodexProfiles` and `DiscoveredProfiles`.
- Produces: `resetDiscoveryForTests(): void`. It forgets the scans under way and the newest listings. A scan from
  before a reset changes nothing when it settles (a generation number).

- [ ] **Step 1: Write the failing tests** in `codexProfileDiscovery.test.ts`, with fake timers and Task 2's fake fs.
  - **Test `10 asks during a stall start one scan: asks before the bound share its answer, asks after it get what it
    found at once, and the next after it settles starts one more`.**
    - Arrange: home `/h` lists `.codex`, and `/h/.config` is held until released. Ask 10 times with distinct but
      equal-valued options: `environment: { TERM: 'xterm-' + i }`, the half with `PATH: ''` and the other half without
      PATH.
    - At the start: readdir of `/h` was called once.
    - At 3,000 ms: all 10 answers are the same object, `complete: false`, and `console.warn` was called once.
    - An 11th ask, after `advanceTimersByTimeAsync(0)`: answered, `complete: false`, `paths` `{'/h/.codex'}`, with no
      new readdir.
    - An ask with `environment: { FOO: '/elsewhere' }` starts a second scan (its readdir of `/h` is the second).
    - Release the hold and `advanceTimersByTimeAsync(0)`. The next ask with the first options reads `/h` again and
      answers `complete: true`.
  - **Test `runs at most 2 scans across homes: one stuck past its bound counts until it settles, and an ask over the
    cap starts none and gets that home's newest listing, or an empty one, marked incomplete`.**
    - Arrange: `/c` completes and lists `/c/.codex`. Every call under `/a` and `/b` is held.
    - Ask `/c` and await it: `complete: true`.
    - Ask `/a`, then at 1,000 ms ask `/b`. The `/b` scan starts (its readdir is seen) while `/a` is stuck.
    - At 3,000 ms `/a` answers `complete: false`. At 4,000 ms `/b` answers `complete: false`: each at its own bound.
    - Over the cap: asks for `/c` and `/d` answer after `advanceTimersByTimeAsync(0)` with no new readdir. They answer
      `{ paths: Set{'/c/.codex'}, complete: false }` and `{ paths: Set{}, complete: false }`.
    - Release `/a` and flush. An ask for `/c` scans again and answers `complete: true`.
  - **Test `keeps the newest listing of at most 8 homes`.**
    - Complete scans for `/k0` … `/k8`, each listing its own `.codex`. Then hold two homes past their bounds.
    - An ask for `/k0` gets an empty listing. An ask for `/k8` gets `{'/k8/.codex'}`. Both are `complete: false`.
      (see answered question 4.)

- [ ] **Step 2: Run them and see them fail**
  - Run: `npx vitest run src/lib/codexProfileDiscovery.test.ts -t "10 asks|at most 2 scans|newest listing"`
  - Expected: 3 failures. The first is `expected 10 to be 1` (each ask scans). The other two find a readdir for `/c`,
    `/d` or `/k0` where none may be.
  - Commit the red tests.

- [ ] **Step 3: Implement the shared scans** in `codexProfileDiscovery.ts`.
  - **The key.** `scanKey(options)` is `JSON.stringify` of the following, compared by value:
    `[home, PATH ?? '', CODEX_HOME ?? '', XDG_CONFIG_HOME ?? '', ...the sorted [name, value] pairs whose value starts
    with '/']`.
  - **Module state.**
    - `scans: Map<key, Scan>`: the unsettled scans, each with its `CodexProfileDiscovery`, its shared `answer` promise
      and a `pastBound` flag;
    - `newest: Map<key, DiscoveredProfiles>`: at most 8 keys, the oldest dropped;
    - a generation number for `resetDiscoveryForTests`.
  - **The dispatch.** The constants say why: `MAX_SCANS = 2`, since a stuck read holds one of libuv's 4 threadpool
    threads until it returns; and `NEWEST_KEYS = 8`.

    ```ts
    const key = scanKey(options)
    const running = scans.get(key)
    if (running) return running.pastBound ? Promise.resolve(soFar(running)) : running.answer // soFar: complete false
    if (scans.size >= MAX_SCANS) return Promise.resolve(overCap(newest.get(key)))       // copy or empty, complete false
    return start(key, options, deps) // Task 2's race; the timer also sets pastBound; on settle, if the generation is
                                     // unchanged: scans.delete(key), newest.set(key, what it found)
    ```
  - **Deps.** An ask that joins a scan under way gets that scan's answer, whatever `deps` it passed. Say so in the JSDoc.

- [ ] **Step 4: Run green**
  - Run: `npx vitest run src/lib/codexProfileDiscovery.test.ts src/lib/codexProfiles.test.ts src/lib/claudeProfiles.test.ts src/services/usage.spec.ts src/lib/connectors/connectors.spec.ts`
    → all pass.
  - Run: `npm run typecheck` → exit 0.

- [ ] **Step 5: Commit** `git add` the 3 files. Red, then code:

  ```
  Codex discovery: red test: one scan per home, at most 2 at once (#5388)

  Harness-Agent: Builder11 (builder, Claude Code, tab Leader)
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
  ```
  Codex discovery: one scan per home, shared by its asks, at most 2 at once (#5388)

  Harness-Agent: Builder11 (builder, Claude Code, tab Leader)
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

### Task 4: Connectors on a cut-off listing: nothing released, a launch says so, and its lock wait fits the core's 5 s

**Files:**
- Modify: `src/lib/connectors/agents.ts`. Affected: `codexProfileFolders`, `recordedProfiles`, `sync` and
  `syncProfileHome`.
- Test: `src/lib/connectors/agents.spec.ts`

**Interfaces:**
- Consumes: Task 2's `listCodexProfiles(): Promise<CodexProfileList>` and Task 3's `resetDiscoveryForTests()`.
- Produces (internal): `interface CodexListing { folders: Set<string>; complete: boolean }`.
  `codexProfileFolders(env): Promise<CodexListing>` caches only a complete listing.
- Produces (internal): `recordedProfiles(record, env, codex: CodexListing | null)`.

- [ ] **Step 1: Write the failing tests** in `agents.spec.ts`.
  - **Mocks.**
    - A hoisted `fsGate = { hold: null as Promise<void> | null }`, with Task 2's pass-through `vi.mock('node:fs/promises')`
      (no counter needed).
    - A pass-through `vi.mock('./store.js')` whose `locked` is `vi.fn(actual.locked)`.
  - **`afterEach`:** `vi.useRealTimers()`, `fsGate.hold = null`, `resetDiscoveryForTests()`. `resetProfileCache()`
    runs in `beforeEach`.
  - Each test uses fake timers. `linear` is connected (the spec's `beforeEach`). `profile = join(home, 'codex-work')`
    has a `config.toml`.
  - **Test `an incomplete listing releases nothing: a recorded Codex home missing from it keeps its entries and its
    record`.**
    - Arrange: `once-a-profile` holds `model = "x"` and a `[mcp_servers.linear]` table, and is recorded with
      `['linear']`. The listing is held forever.
    - Start `sync(vault, env, undefined, 'darwin')`, advance 3,000 ms, then await it.
    - Expect: `config.toml` unchanged, and the record still `['linear']`.
  - **Test `a launch on a Codex home a cut-off listing does not hold writes nothing and says so in one line`.**
    - Arrange: held forever. Start `syncProfileHome(vault, 'codex', profile, env)`, then advance 3,000 ms.
    - Expect: the result is `[]`, `config.toml` is `''`, `projections.json` has no key, and `console.warn` was called
      with exactly `'[connections] profile home not listed in time; launched with what its config holds'`.
  - **Test `a launch waits for the lock what is left of 4.5 s after its listing, at most 3 s`.**
    - Codex: `hold` is a deferred. Start the launch, advance 2,000 ms, release, then await.
    - Expect: the result is `['linear']`, and `vi.mocked(locked).mock.calls.at(-1)![2]` is `2_500`.
    - Claude: a launch on `join(home, '.claude-work')`. The last `locked` wait is `3_000`.
  - **Test `keeps only a complete listing for 30 s`.**
    - Cut off: held forever, launch, advance 3,000 ms. Expect `[]`.
    - Then `resetDiscoveryForTests()` (the stuck read is gone) and `fsGate.hold = null`.
    - Launch again at once. Expect `['linear']`: it listed afresh.

- [ ] **Step 2: Run them and see them fail**
  - Run: `npx vitest run src/lib/connectors/agents.spec.ts -t "incomplete listing|cut-off listing|4.5 s|complete listing"`
  - Expected: 4 failures.
    - The release case: `config.toml` lost its linear table.
    - The launch case: `expected "warn" to be called with arguments: [ '[connections] profile home not listed in time; …' ]`.
    - The wait case: `expected 3000 to be 2500`.
    - The cache case: `expected [] to deeply equal [ 'linear' ]` (the cut-off listing was cached).
  - Commit the red tests.

- [ ] **Step 3: Implement in `agents.ts`.**
  - `codexProfileFolders` returns `{ folders, complete }` and stores the 30 s cache only when `complete`.
  - **`recordedProfiles`, for a `codex:` folder missing from the listing:** release and forget it only when
    `codex?.complete`. Otherwise (an incomplete listing, or `null`) it is neither written nor released, and stays
    recorded.
  - **`syncProfileHome`, for `codex`:**
    - time the listing with `Date.now()` before and after;
    - if the listing lacks `real(folder)`: when it is incomplete, `console.warn` the line above; return `[]` either
      way;
    - pass `Math.min(3_000, 4_500 - listingMs)` to `project`, and leave Claude at `3_000`;
    - the why-comment: the core waits 5 s for this answer (`core/connectorsLink.ts` `SYNC_WAIT_MS`), so the listing and
      the lock together end inside it, and the core is unchanged.

- [ ] **Step 4: Run green**
  - Run: `npx vitest run src/lib/connectors/agents.spec.ts src/lib/connectors/connectors.spec.ts src/services/connectors.spec.ts src/architecture.failureLogs.spec.ts src/testing/coreSpecs.spec.ts`
    → all pass.
  - Run: `npm run typecheck` → exit 0.

- [ ] **Step 5: Commit** `git add` the 2 files. Red, then code:

  ```
  Connectors: red test: a cut-off Codex listing takes nothing away (#5388)

  Harness-Agent: Builder11 (builder, Claude Code, tab Leader)
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
  ```
  Connectors never release on a cut-off Codex listing; a launch's lock wait fits the core's 5 s (#5388)

  Harness-Agent: Builder11 (builder, Claude Code, tab Leader)
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

---

## Verification

On the final head, in a worktree at that head. Each command starts with the Global Constraints prefix, from `cli/`
unless it says otherwise.

1. **20 runs of the changed specs.** Expected: no `failed at run` line, 20 passes.

   ```bash
   for i in $(seq 1 20); do npx vitest run src/lib/codexProfileDiscovery.test.ts src/lib/codexProfiles.test.ts \
     src/lib/claudeProfiles.test.ts src/services/usage.spec.ts src/services/models.spec.ts \
     src/lib/connectors/agents.spec.ts src/lib/connectors/connectors.spec.ts src/lib/connectors/mcpShim.spec.ts \
     src/lib/connectors/rest.spec.ts src/lib/connectors/vaultSync.spec.ts src/services/connectors.spec.ts \
     || { echo "failed at run $i"; break; }; done
   ```
2. **Typecheck:** `npm run typecheck` → exit 0.
3. **The core's door:** `npx vitest run src/architecture.spec.ts src/architecture.failureLogs.spec.ts src/testing/coreSpecs.spec.ts`
   → pass. `src/architecture.coreFiles.txt` and `src/architecture.coreSpecs.txt` are unchanged
   (`git diff --stat origin/main -- src/architecture.core*.txt` is empty).
4. **Numbers before and after**, for the PR body. These are this Mac's real home and PATH, read only, with a throwaway
   data folder.
   - Run a scratch script (not committed) once in a worktree at `origin/main` and once at the head, 5 times each:
     `ADAPTER_DATA_DIR=$(mktemp -d) npx tsx <scratch>/measure.mts`.
   - The script imports `listCodexProfiles` from the worktree's `src/lib/codexProfiles.ts`, with `await`, which works
     on both. Around each call, `perf_hooks.monitorEventLoopDelay({ resolution: 1 })` records the loop's longest
     block. It prints `{ ms, loopMaxMs, profiles }`.
   - Expected: about 50 ms of block before; `loopMaxMs` near the resolution after, with the same profile count.
5. **The local gate,** from a clean tree at the repo root of a worktree at the head (spec, plan and code committed):
   `PATH=$HOME/.harness/runtime/node-v24.22.2-darwin-arm64/bin:$PATH HARNESS_TEST_WORKERS=4 python3 -I scripts/local-checks.py --run`.
   - Expected: a `harness-local-checks` fence with `cli-core` passed. It is required by `cli/src/services/*` and by the
     changed specs in `architecture.coreSpecs.txt`; no other check applies.
   - It holds `services/usage.ts`, `models.ts` and `connectors.ts` at 100%. Its receipt goes in the PR body.
6. **CI:**
   - **Linux:** `cli-typecheck` (ubuntu-latest) and `cli-tests` (4 shards, ubuntu-24.04, the whole unit suite) run
     every changed spec.
   - **Windows:** the change to `src/lib/connectors/agents.ts` selects `windows-e2e` (`.github/workflows/windows.yml`,
     `windows-pty`, x64), through `WINDOWS_SPEC_FOLDER_IMPORTS`. It runs `WINDOWS_SPECS`: `lib/windows/` (whose
     `bridgePipe.windows.real.spec.ts` loads `agents.ts`), `lib/connectors/call.spec.ts` and `lib/uninstall/`. None of
     the changed specs is in that list (answered question 7: named in the PR's "Found, not done"; the leader files the proposal).
   - **macOS:** the local gate (5) and the 20 runs (1).

## Platforms

- **macOS, Linux and Windows** run the same discovery and connectors code.
- **On Windows**, PATH segments still count only when they start with `/` (unchanged), and a drive-letter `CODEX_HOME`
  is still taken. The existing hostPlatform-mocked tests keep covering both.
- **`fs/promises.realpath` is the native resolver** (like `realpathSync.native`). Discovery uses a real path only to
  tell files apart and to spot Codex data files, never in a listed path, so a resolver difference (case, a `subst`
  drive) changes no listing.
- **Where each runs:**
  - macOS: tested locally and in the gate;
  - Linux: tested in CI;
  - Windows: only loaded by the Windows CI specs named above.

## Size

About 20 files and about 800 changed lines, `docs/plans` not counted:
- product code, 10 files, about 330 lines. `codexProfileDiscovery.ts` is the most, about 150 across Tasks 2 and 3. The
  rest are `agents.ts` about 80, `connect.ts`, `vaultSync.ts` and `command.ts` about 25, `services/*` about 35, and
  `codexProfiles.ts` and `claudeProfiles.ts` about 20.
- specs, 9 files, about 470 lines. New cases are about 300. Moving to `await` is about 170.

## Questions the leader answered (2026-12-15: all seven recommendations taken)

1. **Commits per task.** The brief asks for one commit per task that passes typecheck and its specs. phases.md phase 3
   asks for the red test committed before its code, and landing checks for it. A red commit that names a new interface
   (Task 2's `deps.fs` and `UsageDeps.profiles`) fails typecheck. *Recommendation:* two commits per task, as written;
   only the code commit must pass typecheck.
2. **How the stalled fs reaches discovery above its own spec.** Choose between a pass-through `vi.mock('node:fs/promises')`
   gate in `usage.spec.ts` and `agents.spec.ts`, or threading `deps.fs` through `profileHome`, `listCodexProfiles` and
   `UsageDeps`. Connectors have no slot for it without a new `sync` parameter. *Recommendation:* the mock. Discovery
   keeps `deps.fs` for its own spec, as the spec says, and no other production signature gains a test-only parameter.
   The empty home and PATH come in through a new `UsageDeps.profiles`.
3. **Where the cap tests live.** The spec lists "a different-key ask during a stuck scan…" and "with 2 scans stuck…"
   under `agents.spec.ts`. The behavior lives in discovery. *Recommendation:* `codexProfileDiscovery.test.ts`
   (Task 3), which code standard 3 asks for ("at the layer where the behavior lives"). Connectors' cut-off handling
   keeps its own tests (Task 4).
4. **The newest listing kept per key is unbounded in the spec.** *Recommendation:* at most 8 keys, the oldest dropped
   (code standard 4: every list bounded), with a test.
5. **`addApiKey` becomes async.** The spec says `finish`'s callers already sit in async code, but `addApiKey` is
   synchronous (code fact 2). *Recommendation:* make it async. Its three throw assertions become `rejects`.
6. **A scan that throws.** None should: every fs call catches its own error. *Recommendation:* it answers what it
   found with `complete: false`, so connectors never release on it, and logs `[codex-profiles] discovery stopped:
   <errorKind>`.
7. **Windows proof.** No changed spec runs on Windows CI. Putting `codexProfileDiscovery.test.ts` in `WINDOWS_SPECS`
   would need skips on its PATH and execute-bit cases, and a `scripts/ci-plan.py` change. *Recommendation:* not in this
   item. The PR names Windows as loading `agents.ts` only in CI, and the Windows-specific rules are unchanged and
   covered by the mocked-host tests.

**The leader's other words on the plan (2026-12-15).**
- The 4 tasks land as separate commits, and the PR stays in one piece unless review asks to split it.
- Services stay at 100% coverage.
- `cli-core` runs once, on the final head (Node 24.22.2, `HARNESS_TEST_WORKERS=4`).
- Windows goes in the PR's "Found, not done" section, and the leader files that proposal.
