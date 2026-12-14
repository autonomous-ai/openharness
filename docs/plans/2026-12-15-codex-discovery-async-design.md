# Codex profile discovery leaves the daemon's thread (#5388)

## Intent

`usage_read` for a Codex profile that is not the default account's, known or unknown, works out which folder the id
names by running the machine's whole Codex profile discovery **synchronously**:
`services/usage.ts readerOf` → `lib/claudeProfiles.ts profileHome` → `lib/codexProfiles.ts listCodexProfiles` →
`lib/codexProfileDiscovery.ts discoverCodexProfiles`.

That discovery reads:
- every bin folder on PATH (up to 24 × 512 entries);
- the shell startup files;
- every shell script it finds, each one read and parsed.

On this Mac that is about 1,700 sync fs calls per ask (about 50 ms). On CI runners it takes 0.6–1.3 s, and one shard
took 85,836 ms (#5379, job 151934234102).

Its 3 s bound (`TIMEOUT_MS`) is checked only between fs calls, so one stalled call holds it past the bound. On demand,
one `readSync` stalled for 12 s made the ask take 12,133 ms, and a 100 ms timer started beside it fired at 12,012 ms:
the event loop was blocked throughout.

The usage service runs inside the daemon core unless it runs out of process (`core/main.ts:1874`). A slow disk then
blocks the core, and every agent's terminal with it.

The same synchronous discovery runs in two more places:
- `codex_profiles_list` (`services/models.ts:424`);
- connectors' `codexProfileFolders` (`lib/connectors/agents.ts:286`, cached 30 s). Connectors can also run inside the
  core (`main.ts:1902`).

The people who wait are:
- Desktop's account picker, when it opens;
- the phone's Usage page, each minute;
- anyone asking about a profile that was removed;
- connectors, at every connection change and every launch on a profile home.

## Goals

- No Codex profile discovery runs on a daemon process's event loop. Every fs call it makes is async.
- **A real bound.** A discovery answers within 3 s of its start, with what it has found by then, even when an fs call
  never returns. A cut-off answer is marked incomplete. One log line names it, with counts only.
- **One discovery at a time** (the leader). A stuck async fs call still holds one of libuv's 4 threadpool threads, so:
  - callers share the scan under way (its promise);
  - a scan cut off at the bound is not restarted until it settles;
  - 10 asks during a stall start one scan, and a test shows it.
- Every caller of the listing awaits it: `usage_read`, `codex_profiles_list` and connectors.
- `usage.spec` stops reading the runner's real PATH, so its "unknown profile" case cannot hang on CI.
- 20 runs of the changed specs pass at `HARNESS_TEST_WORKERS=4`, and CI's shard passes too.

## Non-goals

- Claude's profile listing (`listClaudeProfiles`). It is bounded by counts: 3 folder listings and 2 stats per candidate,
  about 1 ms and 8 calls for an unknown id. It stays as it is.
- The linked-profiles state file read (`readLinkedPaths`) and the per-candidate `resolveCodexProfilePath`. These are a
  few sync calls each, like every state read in the daemon.
- What discovery finds, and how it reads shell files. The parser, the file and entry limits and the conventional homes
  stay as they are.
- Any cache beyond sharing the scan under way. Connectors keep their 30 s cache. `usage_read` and
  `codex_profiles_list` read a fresh listing, or share the one under way.

## Anti-goals

- **A cut-off listing never takes a profile away** (builder's call, agreed by the leader, with a test). Connectors never
  release a Codex profile home's entries on an incomplete listing. Today a listing cut off at 3 s can release a real
  profile's entries, and a busy threadpool makes cut-offs likelier.
- **No restart storm.** Asks arriving while a scan is stuck never start another one.
- **No sync fallback.** The sync function goes: one way to list (code standard 1).

## Approaches

The leader approved the first approach in outline (issue comment, 2026-12-15).
1. **Async discovery with a real deadline and one shared scan (chosen).** `fs/promises` throughout the discovery, and a
   timer race at the bound. Callers await it. This fixes every caller with the same cause.
2. **A 30 s cache in `usage_read` alone.** This still blocks on the first ask and after each expiry, leaves the other
   two callers as they are, and the 3 s bound stays unreal. Rejected.
3. **Discovery in a worker thread.** It frees the event loop, but adds a thread, a message protocol and a second module
   format for a few hundred fs calls. A stuck call still holds the worker, so this needs the same one-at-a-time rule.
   Rejected as heavier, with nothing gained over 1.

**For connectors: A, the leader's answer** (2026-12-15).
- **A (chosen).** `sync`, `syncProfileHome`, `finish` and `apply` become async. Each awaits the shared listing before
  the vault's file lock is taken. The lock is never held across an await, and the locked work stays as today.
- **B (rejected).** `sync` stays synchronous and reads the last complete listing. A connection added while no listing is
  fresh would then miss Codex profile homes until some later sync.

## Design

### The scan: `lib/codexProfileDiscovery.ts`

`discoverCodexProfiles(options, deps?)` returns
`Promise<{ paths: Set<string>; complete: boolean; read: { folders: number; files: number } }>`.

- **Async fs calls.** Every fs call is async (`readdir`, `stat`, `realpath`, `access`, and `open` with `FileHandle.read`
  and `close`), taken from an injectable `deps.fs` (default `node:fs/promises`). The read cap and the "regular file
  only" rules stay. A file opened after its stat check is still read with a capped `read`, and its handle is closed in
  `finally`.
- **The real bound.** The scan races a timer of `TIMEOUT_MS` (3 s), started at the scan's start. If the timer wins, the
  answer is what `paths` holds at that moment, with `complete: false`. The scan's own `timedOut()` checks between calls
  stay, so a scan that isn't stuck stops at once.
- **Log line.** When the bound cuts a scan off, one line: `[codex-profiles] discovery stopped at its 3 s bound after N
  folders and M files`. Counts only, never a path.
- **One scan at a time,** held at module level:
  - **While a scan runs and is inside its bound,** an ask joins it: same answer, same moment.
  - **Once the bound has passed,** and the scan is still unsettled (an fs call stuck in the pool), an ask is answered at
    once, `complete: false`, with what the stuck scan has found so far. No new scan starts.
  - **Once the scan settles,** the next ask starts a fresh scan.
  - **Key (builder's call).** The shared scan's key is only what discovery reads: home, PATH, and the environment
    values it takes (`CODEX_HOME`, `XDG_CONFIG_HOME`, `ZDOTDIR`, and the absolute-path values its variables keep),
    compared by value. `usage_read`, `codex_profiles_list` and connectors on the same machine then share one scan.
  - **Different keys, and the cap (the leader, 2026-12-15).** Each key has its own shared scan, held to the same rules,
    but at most **2 scans are in flight across all keys**: a scan still unsettled after its bound counts until it
    settles. An ask that would start a third scan starts none. It is answered at once, `complete: false`, with the
    newest listing that key has had (from a scan under way or settled), or an empty listing if there is none. So stuck
    scans can never take all 4 of libuv's threadpool threads, whatever the keys. Every ask answers within 3 s of its
    arrival.
  - **Test seam:** `resetDiscoveryForTests()`.

### The listing: `lib/codexProfiles.ts`

`listCodexProfiles(observed, discovery?)` becomes async. It returns `{ profiles: CodexProfile[]; complete: boolean }`;
`complete` comes from the scan, and is true when the scan was not cut off. Linked and observed paths are added as today.
The sync version goes.

### `lib/claudeProfiles.ts profileHome`

It becomes async (`Promise<string | 'default' | null>`), and its Claude branch is unchanged inside. It stays the one id
rule. Its only caller is `services/usage.ts readerOf`, which becomes async; `usage_read` awaits it.

- **The id check stays first:** an id that isn't a string, and an engine other than claude or codex, answer
  `PROFILE_UNKNOWN` at once.
- **The default account's id** answers without a scan.
- **A cut-off listing** that doesn't hold the id answers `PROFILE_UNKNOWN`, as today.

### `services/models.ts codex_profiles_list`

It awaits the listing. `internalOnThrow` already awaits its handler. The reply shape is unchanged; `complete` is not
sent.

### Connectors: `lib/connectors/agents.ts` and its callers

This follows the leader's answer A.
- `codexProfileFolders(env)` becomes async and keeps its 30 s cache. It caches only a complete listing. The value it
  returns carries `complete`.
- **Listing only when needed (builder's call).** Today the listing runs only when `projections.json` records a
  `codex:` home, so someone with no Codex profile homes never pays for discovery. That stays:
  - `sync` reads the record once without the lock. Only if it holds a `codex:` key does it await the listing.
  - `syncProfileHome` awaits the listing for a `codex` folder only.
  - Then `project()` takes the lock and does today's synchronous work with that result. The lock is never held across
    an await.
  - Under the lock, a `codex:` key that has no listing (written by a concurrent writer since the peek) is treated as an
    incomplete listing: neither applied nor released.
- **A launch on a Codex folder missing from a cut-off listing (builder's call).** It gets no entries and is not
  remembered, as today. Trusting the folder would weaken the rule that Harness writes only into a folder the machine
  lists. One log line says so (`[connections] profile home not listed in time; launched with what its config holds`).
  The next sync with a complete listing reaches it.
- **The launch's budget (builder's call).** The core waits 5 s for `syncProfileHome` when connectors run out of process
  (`core/connectorsLink.ts SYNC_WAIT_MS`). So `syncProfileHome`'s lock wait becomes
  `min(3 s, 4.5 s − the time the listing took)`, and the edge answers inside the core's wait. The core is unchanged.
- `recordedProfiles`: a Codex folder missing from an incomplete listing is neither applied nor released, and stays
  recorded. A missing folder on a complete listing is released, as today.
- The callers that now await are:
  - `finish` (connect.ts; its 4 callers already sit in async code or a sign-in flow);
  - `disconnect`;
  - `apply` (vaultSync.ts);
  - the CLI's `connectors sync`;
  - `services/connectors.ts`: `syncAgents` and the moved-port path, as `void …catch` with today's log line;
  - `syncProfileHome`, which is already async at its port.

### Tests

1. **Red first, at the service** (`services/usage.spec.ts`). `usage_read` for an unknown Codex id, with the discovery's
   injected fs stalled (a promise the test never settles). It answers `PROFILE_UNKNOWN` within the bound, driven by a
   fake clock. A timer due during the stall fires on time. Today the call never yields, so the timer can't fire.
2. **One scan** (`codexProfileDiscovery.test.ts`). 10 asks during a stall start one scan (the injected `readdir` is
   called once per folder, not 10 times). Asks before the bound share its answer. Asks after the bound get the partial
   answer at once. After the stall settles, the next ask starts one new scan.
3. **The log line** appears once per cut-off, with counts and no path.
4. **Connectors** (`agents.spec.ts`):
   - an incomplete listing releases nothing;
   - a record with no `codex:` key starts no discovery;
   - a launch's lock wait is shortened by the listing's time;
   - a different-key ask during a stuck scan starts its own scan and answers within its own bound;
   - with 2 scans stuck, an ask with a third key starts none and gets that key's newest listing, or an empty one,
     marked incomplete.
5. **Existing tests** of `listCodexProfiles`, `discoverCodexProfiles`, `profileHome`, `sync`, `finish`, `apply` and
   `syncProfileHome` move to `await`. What each one checks is unchanged.
6. **`usage.spec`** gives discovery an empty home and an empty PATH (injected), so no case reads the runner's machine.
7. **20 runs** of the changed specs at `HARNESS_TEST_WORKERS=4`; then the local gate (`test:core`) on Node 24.22.2;
   then CI.

### Platforms

macOS, Linux and Windows all run the same discovery code; on Windows the PATH segments must start with `/`, as today.
`fs/promises` behaves the same on all three. The CI matrix covers Linux; the gate covers macOS. Windows runs in the CI
jobs that run these specs.

### Release

The CLI ships at once after the merge (PM). Nothing is stored or synced, and the wire is unchanged.

## Left to the builder

- Exact names and the module-level state's shape.
- Whether `read` counts live on the result or only in the log.
- How the fake fs is built in tests.

## Plan answers (the leader, 2026-12-15)

The leader took all seven of the planner's recommendations:
1. Two commits per task: the red test, then the code.
2. A pass-through `node:fs/promises` mock above discovery, with `UsageDeps.profiles` for the empty home and PATH.
3. The cap tests live in the discovery spec.
4. At most 8 keys keep a newest listing.
5. `addApiKey` becomes async.
6. A scan that throws answers what it found, as incomplete, with one log line naming the error kind only.
7. Windows is not proven in this item. The PR names it in "Found, not done", and the leader files the proposal.
