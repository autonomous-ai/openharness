# Deleting old harnesses (#4901) Implementation Plan

> **For agentic workers:** execute this plan with docs/joining.md phase 3, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Delete always takes a harness out of Harness, however long ago it stopped; the engine's conversation is
erased only on a proof made at review and made again before the erase, and is otherwise kept untouched and named in
`kept`, which the CLI, Desktop and mobile show.

**Architecture:** The purge stays in the daemon core (`cli/src/lib/purgeAgentService.ts`, built in
`cli/src/core/agents/lifecycle.ts`). Proofs stay where they are (`engines/transcriptBindings.ts`,
`lib/nativeHistoryEvidence.ts`) and still fail closed; what changes is what a failed proof means: the engine's part
is kept and the delete goes on with Harness's part. Two proof gaps are closed: absence proven from the nearest
existing folder (Claude Code's gone project folders) and the name rule read from the engine's declared layout
(Antigravity). The apps read the `kept` the daemon already sends for OpenClaw.

**Tech Stack:** TypeScript (Node, vitest) for the CLI and daemon; Flutter (Dart) for Desktop and mobile.

**Spec:** `docs/plans/2026-12-08-delete-old-harnesses-design.md` (Ken's 2026-12-08 revision). Where its Design 2 still
says a transcript or folder recreated during the delete "refuses the delete with nothing deleted", this plan follows
Design 4 and the Tests section: the recreated file is kept untouched and Harness's part is deleted.

## Global Constraints

- **Refusals, nothing deleted, only for:** the monitor's harness (`dsh === 'autonomous/harness-monitor'`); a harness
  still running after its stop (stop threw, or it is still live); a harness busy with another operation
  (`restarting`, `beginResume` taken, `DELETE_IN_PROGRESS`); an agent deleting a harness it did not start (CLI,
  `agentClient/commands.ts`). Today's request-validity refusals stay as they are (open question 2).
- **Engine part, fail closed:** erased only when every proof holds at review and again right before the erase. Any
  proof that cannot be made, fails or changes (no path, a name that does not match, a wrong owner or link, a file or
  store changed between review and erase, a store other data refers to, another harness on the conversation) keeps it
  untouched: no byte, no row. Once kept in a delete, it is never erased later in that delete.
- **Harness's part, always:** stopped record, checkpoints, creation receipt (`eraseRecords`), told lines
  (`eraseFirst`), and through `deleted` the mirror's history, saved names, `agent_deleted` and `purged` (search).
- **Reply:** `kept: [{ what: 'engine-store', reason }]` beside `deleted: true, sessionDeleted: true`, as OpenClaw's
  today; no new field, request or error code.
- **Core:** no new file, service, door or line in `cli/src/architecture.coreFiles.txt`. New imports are files already
  listed there: `lib/agentNames.ts`, `lib/log.ts`, `engines/agy/contract.ts`, `engines/copilot/contract.ts`,
  `engines/grok/contract.ts`.
- **Log:** one line when the engine part is kept for a failed proof: `[purge] <engine> conversation kept · <errorKind>`
  (`errorKind` from `lib/log.ts`; never a path, id or message; `src/architecture.failureLogs.spec.ts` holds it).
- **Kept copy** (E = `engineName(engine)` from `lib/agentNames.ts`: `Claude Code`, `Codex`, `OpenCode`, `Pi`,
  `Antigravity`, …). Tests assert these literally:

  | Kind | Reason |
  |---|---|
  | `refs` (unknown foreign key, trigger) | `E's conversation is kept: other E data refers to it. Delete it in E.` |
  | `dependents` | `E's conversation is kept: other E conversations depend on it. Delete it in E.` |
  | `no-file` (record names no transcript) | `E's conversation is kept: Harness does not know its file. Delete it in E.` |
  | `unverified`, a transcript path on the record | `E's conversation is kept: Harness could not verify <path>.` |
  | `unverified`, no path (store engines) | `E's conversation is kept: Harness could not verify it. Delete it in E.` |
  | `shared` | `E's conversation is kept: another harness uses it.` |
  | `rest` (Antigravity's folder) | `E's other files of this conversation are kept in <folder>.` |
  | OpenClaw | unchanged: `OPENCLAW_STORE_KEPT` |

- **Apps:** `Deleted. ` + the reasons joined by a space, at most 3 reasons, each a non-empty string from
  `kept[].reason`. Desktop: the delete dialog's footer message (`DesktopPromptMessage` inside `DesktopPromptSurface`,
  muted, not the danger color) with Close as the only action. Phone: a `SnackBar`, as its delete errors already are.
  No new element, so no design-doc or gallery change.
- **Platforms:** macOS, Linux, Windows for the CLI and daemon (`windowsShape` stays first on every path the purge
  reads); Desktop on macOS, Windows, Linux; mobile on iOS and Android.

## Review Focus

1. A proof that fails for a passing reason (the engine-homes catalog rewritten during the delete, an `EIO`) now keeps
   the conversation for good instead of a retry: the kept line must name the file and nothing of it may go. Test: T4
   "keeps the transcript on unavailable evidence %s and still deletes the harness".
2. Two harnesses on one conversation: deleting one must not drop the other's recaps, saved names or search entries.
   Test: T5 "two harnesses on one conversation: deleting one keeps it and the other's records".
3. The nearest existing folder at a root's edge: the root itself counts as inside (the project folder gone,
   `projects` there); a folder above every root does not (the whole `projects` gone); a link where a folder was is never
   absence. Tests: T1 binding cases 1, 2 and 4.
4. Windows paths in the name rule: both slashes on Windows, only `/` elsewhere (a POSIX name may hold `\`). Test: T3
   `transcriptNamed` with `windows` true and false.
5. A `kept` the apps did not expect (not a list, entries with no `reason`, four reasons, a long path): the delete still
   counts as done, at most three reasons show, never a raw map. Tests: T8 and T9 state tests.

## Files

| File | Change | Tasks |
|---|---|---|
| `cli/src/engines/transcriptBindings.ts` | `'gone'` absence proof; declared layouts and the name rule | T1, T3 |
| `cli/src/engines/kit/sessionLocation.ts` | `transcriptNamed` for a `TranscriptLocation` | T3 |
| `cli/src/engines/identities.ts` | reads the layouts from `transcriptBindings.ts` | T3 |
| `cli/src/lib/purgeAgentService.ts` | the purge | T1, T2, T3, T4, T5 |
| `cli/src/core/agents/lifecycle.ts` | `deleted` takes the keys to forget | T5 |
| `cli/src/agentClient/commands.ts` | `DELETE_USAGE` copy | T7 |
| `cli/e2e/ends.e2e.ts` | purge end to end | T6 |
| `desktop/lib/state/app_state.dart`, `desktop/lib/widgets/delete_harness_dialog.dart` | kept shown | T8 |
| `mobile/lib/state/app_state.dart`, `mobile/lib/phone/delete_agent.dart` | kept shown | T9 |

T1 to T5 share `purgeAgentService.ts` and its specs: they never run at the same time, in the order T1, T2, T3, T4, T5.
T7, T8 and T9 share no file with anything and can run at once with the rest.

---

### Task 1: Absence proven from the nearest existing folder

Effort `xhigh` (data deletion authority). Depends on: none.

**Files:**
- Modify: `cli/src/engines/transcriptBindings.ts` (`futureDirectory`, `transcriptEvidence`)
- Modify: `cli/src/lib/purgeAgentService.ts` (`inspectNativeHistory`'s `missing`)
- Test: `cli/src/engines/transcriptBindings.spec.ts`, `cli/src/lib/nativeHistoryDeletion.spec.ts`

**Interfaces:**
- Produces: `transcriptEvidence(engine, path, profile?, allowMissing: boolean | 'derived' | 'gone' = false, snapshot?, roots?)`;
  with `'gone'` and no file at `path`, it returns `{ valid, files, matchingRoots, absent: { path: string; anchor: string }, verify }`
  (`absent.path`: the transcript's path under its resolved nearest folder; `anchor`: `nativeFileKey` of that folder).
  `allowMissing: true` (registry, resume) is unchanged: it still needs the parent folder.
- Produces: `futureDirectory` also returns `anchor: { path: string; info: BigIntStats }`, the nearest existing folder.

- [ ] **Step 1: Write the failing tests** in `transcriptBindings.spec.ts` (its `beforeEach` already stubs
  `CLAUDE_PROJECTS_DIR` to `<root>/claude/projects`; `G = join(root, 'claude', 'projects', 'gone-slug', `${A}.jsonl`)`):
  1. `proves a gone transcript absent from its nearest folder inside a root, and holds it once a folder comes back`:
     `mkdirSync(<root>/claude/projects)`; `transcriptEvidence('claude', G, undefined, 'gone')` has `valid: true`,
     `absent.path === G`, and `verify()` does not throw; after `mkdirSync(dirname(G))`, `verify()` throws `'changed'`.
  2. `does not prove a gone transcript from a folder above every root`: no `projects` folder (only `<root>/claude`):
     `valid` is `false`.
  3. `requires an owned nearest folder`: `lstatSync` mocked to give `<root>/claude/projects` `uid + 1n` (as the
     existing owner test does): throws `'owner'`.
  4. `never takes a dangling folder link for absence`: `dirname(G)` a symlink to `<root>/outside-absent`: throws
     `'absent leaf'`.
  5. `an announced file still needs its parent`: `transcriptEvidence('codex', join(home, 'sessions', 'no-day', 'x.jsonl'), undefined, true).valid`
     is `false` (registry's path not widened).

  And in `nativeHistoryDeletion.spec.ts` (its `beforeEach` stubs `CLAUDE_CONFIG_DIR`; Claude's projects root is
  `<root>/CLAUDE_CONFIG_DIR/projects`):
  6. `deletes a stopped Claude Code harness whose transcript and project folder are gone, with everything Harness keeps of it`:
     a `claude` row with `transcriptPath` `<projects>/gone-slug/${ID}.jsonl`, `projects` present, `gone-slug` absent;
     `setup({ eraseFirst, eraseRecords, checkpoints: { deletionFiles: () => [checkpoint] } })` with a real 0600
     checkpoint file. Inspect then delete: `{ deleted: true, sessionDeleted: true }`, no `kept`; the checkpoint file is
     gone; `eraseFirst`, `eraseRecords` and `deleted` each called once; `saved.has(row.agentId)` is `false`.

- [ ] **Step 2: Run them and see them fail**

  Run: `cd cli && npx vitest run src/engines/transcriptBindings.spec.ts src/lib/nativeHistoryDeletion.spec.ts`
  Expected: 1 to 4 and 6 fail (no `'gone'` mode; the purge answers `IDENTITY_UNAVAILABLE`); 5 passes.

- [ ] **Step 3: Implement.** In `transcriptEvidence`, a `'gone'` branch beside `'derived'` for a missing file:
  `futureDirectory(files, dirname(path))` gives the anchor and the absent suffix; `actual = join(missing.path, basename(path))`;
  when the parent is present, `actual` must be a proven absent leaf (as today); `matchingRoots` are the
  `scope.directories` whose key equals the anchor's or that `files.paths.within(anchor.path, …)` places it in;
  `valid` is `matchingRoots.length > 0` plus today's Cursor shape rule on `actual`. Comment why (#4901: 102 Claude Code
  harnesses whose project folders were gone). In `purgeAgentService.ts`, `missing()` asks `'gone'`, refuses with the
  existing `nativeUnavailable` words when `!proof.valid || !proof.absent`, calls `proof.verify()`, and returns
  `proof.absent`; the review's `verify` compares `path` and `anchor` with the review's.

- [ ] **Step 4: Run the tests again.** Same command; all pass, and `src/lib/nativeConsumers.golden.spec.ts` still
  passes (its `missing-codex:cleanup` capture is unchanged).

- [ ] **Step 5: Commit** (red commit with the tests, then the code), messages naming #4901.

### Task 2: A store or a file engine whose data Harness cannot safely erase is kept

Effort `high`. Depends on: none (runs after T1: same files).

**Files:**
- Modify: `cli/src/lib/purgeAgentService.ts` (`inspectNativeHistory`; new `keptReason`)
- Test: `cli/src/lib/purgeAgentService.spec.ts`

**Interfaces:**
- Produces (module-private): `type KeptKind = 'refs' | 'dependents' | 'no-file'` and
  `keptReason(s: Pick<RegisteredSession, 'engine' | 'transcriptPath'>, kind: KeptKind, where?: string): { what: 'engine-store'; reason: string }`,
  the copy of the Kept table. T3, T4 and T5 add `rest`, `unverified` and `shared` to it.
- `inspectNativeHistory` returns `{ bytes: 0, kept: keptReason(s, …) }` (no `database`, no `statements`) where it
  threw these today: a file engine with a session and no `transcriptPath` (`no-file`); a trigger on a table it deletes
  from, or another table with a foreign key to one (`refs`); a session another depends on through `parent_id`,
  `parent_session_id` or `fork_session_id` (`dependents`). Every other failure still throws.

- [ ] **Step 1: Write the failing tests** in `purgeAgentService.spec.ts`, with a `deleteOnce` as in `every record of a harness`:
  - `an OpenCode store other data refers to: the harness is deleted, no row of the store changes, kept names OpenCode`:
    `opencode2Fixture()` plus `CREATE TABLE added(session_id TEXT REFERENCES session_v2(id) ON DELETE CASCADE)`;
    reply `{ deleted: true, sessionDeleted: true, kept: [{ what: 'engine-store', reason: "OpenCode's conversation is kept: other OpenCode data refers to it. Delete it in OpenCode." }] }`;
    every `opencode2Tables` table still has 2 rows; `eraseRecords` and `deleted` called; `stopped.get(id)` is `null`.
  - `likewise a trigger on its tables`: `CREATE TRIGGER t AFTER DELETE ON session_message BEGIN SELECT 1; END` → the
    same `refs` reason, rows unchanged.
  - `likewise a session that depends on it`: a `session_v2` row with `fork_session_id = 'selected-session'` →
    `"OpenCode's conversation is kept: other OpenCode conversations depend on it. Delete it in OpenCode."`.
  - `a Pi record with no transcript path: deleted, kept names Pi`: `engine: 'pi'`, `sessionId` set, `transcriptPath: null` →
    `"Pi's conversation is kept: Harness does not know its file. Delete it in Pi."`.
  - Change the existing `refuses dependent conversations…` and `keeps an OpenCode 2 conversation another was forked from…`:
    `inspectNativeHistory` now resolves to `{ bytes: 0, kept: … }` for the dependent and the unknown table (the
    `eraseNativeHistory` rejections after a change between inspect and erase stay as they are).

- [ ] **Step 2: Run them and see them fail.** `cd cli && npx vitest run src/lib/purgeAgentService.spec.ts`: the new
  tests answer `DELETE_REFUSED` / `IDENTITY_UNAVAILABLE`.
- [ ] **Step 3: Implement** the three early returns and `keptReason` (engine name from `engineName`).
- [ ] **Step 4: Run** the same file plus `src/lib/nativeHistoryDeletion.spec.ts`; all pass.
- [ ] **Step 5: Commit** red, then green.

### Task 3: Antigravity's transcript, named by its declared layout

Effort `xhigh` (it widens what may be erased). Depends on: T2 (`keptReason`).

**Files:**
- Modify: `cli/src/engines/kit/sessionLocation.ts` (new `transcriptNamed`)
- Modify: `cli/src/engines/transcriptBindings.ts` (new `transcriptLocations`, `transcriptNamedFor`)
- Modify: `cli/src/engines/identities.ts` (its local `transcripts` record replaced by `transcriptLocations`)
- Modify: `cli/src/lib/purgeAgentService.ts` (name check; the `rest` kept line)
- Test: `cli/src/engines/kit/sessionLocation.spec.ts`, `cli/src/engines/transcriptBindings.spec.ts`, `cli/src/lib/nativeHistoryDeletion.spec.ts`

**Interfaces:**
- Produces: `transcriptNamed(rule: TranscriptLocation, id: string, path: string, windows = false): boolean`: `rule.id`
  accepts `id` and the path's last segments (split on `/`, or on `/` and `\` when `windows`) are, by kind:
  `direct` `[id, ...rule.file]`; `projects` `[rule.folder, id, id + rule.suffix]`; `cwd` `[id, rule.file]` (the shapes
  `locateTranscript` builds).
- Produces: `transcriptLocations = { cursor, grok, agy, copilot }` (the contracts' `*_TRANSCRIPT`), and
  `transcriptNamedFor(engine: AgentEngine, id: string, path: string, platform: NodeJS.Platform = process.platform): boolean`:
  the declared layout where the engine has one; otherwise today's id-in-name forms, moved here from the purge
  (`<id>/…`, `<id>.jsonl`, `<id>.json`, `…-<id>.jsonl`, `…_<id>.jsonl`; open question 1).
- `KeptKind` gains `rest`: for a `direct` layout whose `file` has more than one segment (Antigravity alone today), the
  conversation folder (the path less `file.length` segments) is named in `kept` when it exists at review, beside the
  erased transcript; on the missing-transcript path too.

- [ ] **Step 1: Write the failing tests.**
  - `sessionLocation.spec.ts`, `names a transcript by its declared layout`: `AGY_TRANSCRIPT` takes
    `/h/brain/<uuid>/.system_generated/logs/transcript_full.jsonl` and refuses `/h/brain/<uuid>/transcript_full.jsonl`,
    another uuid's, and an id `rule.id` refuses; `CURSOR_TRANSCRIPT` takes `…/agent-transcripts/<id>/<id>.jsonl`;
    `GROK_TRANSCRIPT` takes `…/<uuid>/updates.jsonl`; the agy path written with `\` is taken with `windows` true and
    refused with it false.
  - `transcriptBindings.spec.ts`, `names each engine's transcript by its layout, else by its id`: agy as above; Claude
    `…/<A>.jsonl`, Codex `…/rollout-2026-12-08T00-00-00-<A>.jsonl`, Pi `…/2026-12-08T00-00-00-000Z_<A>.jsonl` true;
    Codex `…/other.jsonl` false.
  - `nativeHistoryDeletion.spec.ts` (stub `AGY_HOME` in its `beforeEach` list), `deletes an Antigravity harness: its transcript goes, the rest of its folder stays and is named`:
    `brain/<ID>/.system_generated/logs/transcript_full.jsonl` and `brain/<ID>/task.md`; inspect then delete:
    `{ deleted: true, sessionDeleted: true, kept: [{ what: 'engine-store', reason: `Antigravity's other files of this conversation are kept in ${join(AGY_HOME, 'brain', ID)}.` }] }`;
    the transcript is gone, `task.md` is there.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/engines/kit/sessionLocation.spec.ts src/engines/transcriptBindings.spec.ts src/lib/nativeHistoryDeletion.spec.ts`:
  the new tests fail (no such exports; the agy delete answers `DELETE_REFUSED`).
- [ ] **Step 3: Implement**; `inspectNativeHistory` calls `transcriptNamedFor(engine, id, path, platform)` where the
  fixed check was, keeping its refusal words.
- [ ] **Step 4: Run** those files plus `src/engines/nativeLocation.golden.spec.ts`, `src/lib/nativeConsumers.golden.spec.ts`
  and `src/engines/identities.hermes.spec.ts`; all pass, goldens unchanged.
- [ ] **Step 5: Commit** red, then green.

### Task 4: A proof that fails keeps the engine's part; the harness is still deleted

Effort `xhigh` (data, the core's fail-closed rule). Depends on: T1 (the missing-transcript review it re-proves), T2
(`keptReason`).

**Files:**
- Modify: `cli/src/lib/purgeAgentService.ts` (`PurgeAgentService.request`)
- Test: `cli/src/lib/purgeAgentService.spec.ts`, `cli/src/lib/nativeHistoryDeletion.spec.ts`, `cli/src/lib/nativeHistoryAuthority.spec.ts`

**Interfaces:**
- `KeptKind` gains `unverified`. Private to the class:
  - `engineHistory(s): Promise<History>`: the engine's review; never throws: a throw from `inspect` becomes
    `keptInstead(s, error)`.
  - `keptInstead(s, error): History`: logs the Global Constraints line and returns `{ bytes: 0, kept: keptReason(s, 'unverified') }`.
  - `proven(history, s): History`: runs `history.verify?.()`; a throw becomes `keptInstead`.
- In `request`, a local `engine: History` starts as the review's history and only ever moves to kept:
  at review (`engineHistory`); before the stop (`proven`); after the stop when the saved conversation or transcript
  path differs from the review's (was "The saved conversation changed while stopping"); after the reservation
  (`proven`); when the saved record changed during a worktree removal (was "Its native history was kept"); and when
  `erase` throws (the file unlink and the store's transaction leave nothing changed on a throw). The reply's `kept`,
  `sharedStore` and `freedBytes` come from `engine`. `stop`'s errors, `current()`, the reservation, `eraseFirst`,
  `eraseRecords` and checkpoint files keep today's behavior; `IDENTITY_UNAVAILABLE` remains only for what `stop`
  throws. In `inspect`, `history` comes from `engineHistory` before the `try`, which then holds only the checkpoint
  files: with `includeWorktree`, only their failure still makes session data unavailable.

- [ ] **Step 1: Write the failing tests** (new, or the named existing ones rewritten):
  - `nativeHistoryDeletion.spec.ts`, new `a Claude Code transcript recreated between review and delete is kept untouched, and the harness is deleted`
    (T1's fixture; after the review, `gone-slug/${ID}.jsonl` written): `{ deleted: true, sessionDeleted: true,
    kept: [{ what: 'engine-store', reason: `Claude Code's conversation is kept: Harness could not verify ${G}.` }] }`,
    the new file's bytes unchanged, `deleted` called, the saved record gone.
  - `nativeHistoryDeletion.spec.ts`, new `a nearest folder above every root, or not the user's, keeps the conversation and deletes the harness`:
    no `projects` folder; then `projects` present with `lstatSync` giving it `uid + 1n` (as T1's case 3): each
    `{ deleted: true, kept: [unverified] }`, the saved record gone.
  - `nativeHistoryDeletion.spec.ts`, `retains the same confirmation through a one-shot final native-target read failure`
    becomes `a read failure at the erase keeps the transcript untouched and deletes the harness`: one delete,
    `{ deleted: true, kept: [unverified] }`, the file is there, `stop` once.
  - `nativeHistoryDeletion.spec.ts`, `keeps history when saved binding changes during the worktree await` (the
    `saved binding` case only): `{ deleted: true, worktreeDeleted: true, sessionDeleted: true, kept: [unverified] }`,
    the transcript there.
  - `nativeHistoryDeletion.spec.ts`, Pi `unavailable header`: `{ deleted: true, worktreeDeleted: true, kept: [unverified] }`;
    `failed removal` stays `DELETE_REFUSED`.
  - `nativeHistoryDeletion.spec.ts`, `keeps in-flight and held confirmations at capacity…`: the pending delete answers
    `{ deleted: true, kept: [unverified] }`; the rest of the test (64 reviews, then capacity) as now.
  - `nativeHistoryAuthority.spec.ts`, `keeps the review on unavailable evidence %s, then permits the same reviewed retry`
    becomes `keeps the transcript on unavailable evidence %s and still deletes the harness` (Review Focus 1): one
    delete, `{ deleted: true, sessionDeleted: true, kept: [unverified] }`, `removed` and `deleted` called once, the
    transcript there; with a worktree, `removeTree` called.
  - `purgeAgentService.spec.ts`: `keeps history if stopping fails, another harness uses it, or the file was replaced`:
    stopping fails stays an error with the transcript there; the replaced file now gives `{ deleted: true, kept: [unverified] }`
    with `'different file'` still in it. `refuses symlinks, hard links, foreign conversation names and monitor deletion`
    becomes `keeps a symlinked, hard-linked or foreign-named transcript untouched, and still refuses the monitor's harness`.
    New `a store changed between review and delete keeps every row`: Hermes `dbFixture()`, review, insert a child
    session, delete → `kept: [{ reason: "Hermes's conversation is kept: Harness could not verify it. Delete it in Hermes." }]`,
    row counts unchanged. New `refuses, with nothing deleted, a harness still running, restarting, being resumed or being deleted, and the monitor's`
    (`stop` leaves it live; `restarting: () => true`; `stopped.beginResume` held; two deletes at once; the monitor's
    `dsh`): each answers `error`, the transcript and the saved record are there, `deleted` not called. New: one kept
    delete logs `[purge] codex conversation kept · ` and no path (spy on `console.warn`).
- [ ] **Step 2: Run** `cd cli && npx vitest run src/lib/purgeAgentService.spec.ts src/lib/nativeHistoryDeletion.spec.ts src/lib/nativeHistoryAuthority.spec.ts`:
  the changed tests fail with today's `IDENTITY_UNAVAILABLE` / `DELETE_REFUSED`.
- [ ] **Step 3: Implement** as in Interfaces. Comments say why (Ken, 2026-12-08: delete takes the harness out of
  Harness; the engine's data goes only on a proof).
- [ ] **Step 4: Run** those three plus `src/lib/purgeAtFolderTrust.spec.ts`, `src/lib/purgeAgentService.folder.spec.ts`
  and `src/architecture.failureLogs.spec.ts`; all pass (the folder-trust refusals come from `stop` and stay).
- [ ] **Step 5: Commit** red, then green.

### Task 5: Another harness on the same conversation: kept, and its records untouched

Effort `xhigh` (data across harnesses). Depends on: T4 (the delete goes on with a kept engine part).

**Files:**
- Modify: `cli/src/lib/purgeAgentService.ts` (`current`, new `sharedKeys`, `PurgeDeps.deleted`)
- Modify: `cli/src/core/agents/lifecycle.ts` (its `deleted`)
- Test: `cli/src/lib/purgeAgentService.spec.ts`, `cli/src/lib/nativeHistoryDeletion.spec.ts`, `cli/src/core/agents/lifecycle.spec.ts`

**Interfaces:**
- `PurgeDeps.deleted(session: RegisteredSession, conversations: string[]): void | Promise<void>`: `conversations` are
  the harness's `sessionId` and `earlierSessionIds` that no other harness here (`deps.sessions()`) has as its
  `sessionId` or in its `earlierSessionIds`. Lifecycle forgets the mirror's history, the saved names and the search
  entries (`purged`) of those keys only.
- `current()` loses its `deletingHistory` flag and the "Another harness uses this conversation" refusal; `KeptKind`
  gains `shared`, chosen at review, after the stop and again before the erase when the harness's `sessionId` is among
  the other harnesses' keys.

- [ ] **Step 1: Write the failing tests.**
  - `purgeAgentService.spec.ts`, `two harnesses on one conversation: deleting one keeps it and the other's records`:
    a stopped `other-agent` with the same `sessionId`; inspect then delete:
    `{ deleted: true, sessionDeleted: true, kept: [{ what: 'engine-store', reason: "Codex's conversation is kept: another harness uses it." }] }`,
    the transcript there, `deleted` called with `(expect.objectContaining({ agentId: session.agentId }), [])`,
    `stopped.get('other-agent')` still there. (Replaces that case in `keeps history if stopping fails…`.)
  - `nativeHistoryDeletion.spec.ts`, `keeps history when shared conversation changes during the worktree await`:
    `{ deleted: true, worktreeDeleted: true, sessionDeleted: true, kept: [shared] }`, the transcript there.
  - `lifecycle.spec.ts`: `waits for saved-name deletion…` calls `purge.deleted(row(), ['s1'])`; new
    `forgets only the keys it is given`: `purge.deleted(row({ earlierSessionIds: ['k1'] }), ['k1'])` → `deleteHistory`
    only `'k1'`, `deleteSavedNames(['a1', 'k1'])`, `purged('a1', ['k1'])`.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/lib/purgeAgentService.spec.ts src/lib/nativeHistoryDeletion.spec.ts src/core/agents/lifecycle.spec.ts`; they fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** those, then `cd cli && npx vitest run --coverage src/core/agents/lifecycle.spec.ts` to see
  `lifecycle.ts` stay at 100% (the gate is `npm run test:core`, run once at the end).
- [ ] **Step 5: Commit** red, then green.

### Task 6: End to end: a gone folder deletes, a changed transcript is kept

Effort `high`. Depends on: T1, T4. Tests only: the behavior lands in T1 and T4, so no red step; one commit.

**Files:**
- Modify: `cli/e2e/ends.e2e.ts`

- [ ] **Step 1: Write the tests** (real daemon, private tmux, fake engines, as the file's other cases):
  - In `%s: found by search until purged…`, drop the `held` segment (the `'{'` header, `IDENTITY_UNAVAILABLE`, restore
    and retry); the clean purge, the forged review and the search checks stay.
  - New `it.each(engines)`, `%s: a transcript changed after the review is kept untouched, and the harness still leaves`:
    review, write `'{'` into the transcript, delete → `{ deleted: true, sessionDeleted: true }` and one `kept` whose
    `reason` contains the transcript's path; the file still reads `'{'`; the row leaves `agents_list` with
    `includeStopped: true`; `session_search` forgets it.
  - New `claude: a stopped harness whose project folder is gone is deleted`: a turn, Stop Harness (`agent_delete`),
    remove the transcript's folder, review and delete → `{ deleted: true, sessionDeleted: true }` and no `kept`; the
    row leaves `agents_list` with `includeStopped: true`.
- [ ] **Step 2: Run** `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/ends.e2e.ts` (a background
  command; minutes): all pass.
- [ ] **Step 3: Commit.**

### Task 7: `harness delete`: old stopped harnesses, and the help's words

Effort `medium`. Depends on: none. No red test (open question 5): one commit.

**Files:**
- Modify: `cli/src/agentClient/commands.ts` (`DELETE_USAGE`)
- Test: `cli/src/agentClient/commands.spec.ts` (`describe('harness delete')`)

- [ ] **Step 1: Add the guard tests:** `deletes a harness stopped 8 days ago, by name and by id`: a stopped frame with
  `updatedAt` 8 days before the harness's `now` → `EXIT.ok`, `inspect` then `delete` sent for it; and an agent asking
  for that one when it did not start it → `EXIT.refused`, no `agent_purge`.
- [ ] **Step 2: Change `DELETE_USAGE`'s third sentence** to: `A conversation Harness cannot prove safe to erase is kept,
  and the output says what and where. A closed harness can be deleted too, however long ago it closed.` (the rest as now).
- [ ] **Step 3: Run** `cd cli && npx vitest run src/agentClient/commands.spec.ts`; all pass.
- [ ] **Step 4: Commit.**

### Task 8: Desktop says what was kept

Effort `high`. Depends on: none (the daemon already sends `kept` for OpenClaw).

**Files:**
- Modify: `desktop/lib/state/app_state.dart` (`purgeAgent`)
- Modify: `desktop/lib/widgets/delete_harness_dialog.dart`
- Test: `desktop/test/delete_harness_dialog_test.dart` (new), `desktop/test/agent_purge_state_test.dart`

**Interfaces:**
- Produces: `typedef PurgeOutcome = ({String? error, List<String> kept});` and
  `Future<PurgeOutcome> purgeAgent(String machineId, String agentId)`: `error` as today's message (then `kept` is
  empty); after a confirmed delete, `kept` is the reply's `kept[].reason` strings, non-empty, at most 3. The harness
  leaves the list either way, as now.
- The dialog: no `kept`, it closes (as now); with `kept`, it stays: the footer shows
  `Deleted. <reasons joined by a space>` as a muted `DesktopPromptMessage` in a live region, announced, and Close is
  the only action, focused. Its doc comment and the dialog's no longer say the conversation always goes.

- [ ] **Step 1: Write the failing test** `delete_harness_dialog_test.dart`, opened as `test/fork_agent_test.dart`
  opens Fork Harness (a `MaterialApp` button calling `confirmDeleteHarness`), with `PurgeConnection` from
  `agent_purge_state_test.dart` answering delete with
  `{deleted: true, sessionDeleted: true, kept: [{what: 'engine-store', reason: "OpenCode's conversation is kept: other OpenCode data refers to it. Delete it in OpenCode."}]}`:
  tap `open`, tap the `agent-delete-confirm` button, `pumpAndSettle`; expect
  `Deleted. OpenCode's conversation is kept: other OpenCode data refers to it. Delete it in OpenCode.`, no
  `agent-delete-confirm`, the harness gone from `app.stateOf('m')!.agents`; tap `Close`; the dialog is gone. A second
  test: with no `kept`, Delete closes the dialog.
- [ ] **Step 2: Run** `cd desktop && flutter test test/delete_harness_dialog_test.dart`: the kept test fails (the
  dialog closes).
- [ ] **Step 3: Implement**, and update `agent_purge_state_test.dart` to the record (`(await app.purgeAgent('m', 'a0')).error`)
  with a new `a delete answered with kept says its reasons, and the harness leaves the list`, and
  `a kept that is not a list of reasons is no reason` (`kept: 'x'`, `[{}]`, four reasons → `[]`, `[]`, the first three).
- [ ] **Step 4: Run** `cd desktop && flutter test test/delete_harness_dialog_test.dart test/agent_purge_state_test.dart && flutter analyze`.
- [ ] **Step 5: Commit** red, then green.

### Task 9: The phone says what was kept

Effort `high`. Depends on: none.

**Files:**
- Modify: `mobile/lib/state/app_state.dart` (`purgeAgent`, `_purgeAgent`, `_agentPurges`, `deleteMovedConversation`)
- Modify: `mobile/lib/phone/delete_agent.dart` (`confirmPurgeAgent`)
- Test: `mobile/test/phone_delete_agent_test.dart`, `mobile/test/state/purge_agent_test.dart`, `mobile/test/state/change_agent_test.dart`

**Interfaces:**
- Produces: the same `PurgeOutcome` record and parsing as T8, in the phone's `app_state.dart`;
  `Future<PurgeOutcome> purgeAgent(…)` (a second press joins the first, as now).
- `confirmPurgeAgent`: an `error` shows its `SnackBar` as now; a `kept` shows `Deleted. <reasons>` in one.
  `deleteMovedConversation` (Change agent): an `error` → `Switched. The old conversation was kept: <error>` as now;
  a `kept` → `Switched. <reasons>`; neither → `null`.

- [ ] **Step 1: Write the failing test** in `phone_delete_agent_test.dart`, `Delete Harness answered with kept says what stayed`:
  `_Conn` answers delete with the OpenCode `kept` above; long-press the first `AgentTile`, tap `Delete Harness…`, tap
  `Delete`, `pumpAndSettle`; a `SnackBar` reads `Deleted. OpenCode's conversation is kept: …`; the agent is gone.
- [ ] **Step 2: Run** `cd mobile && env -u TMUX flutter test test/phone_delete_agent_test.dart`: it fails (no SnackBar).
- [ ] **Step 3: Implement**; update `purge_agent_test.dart` to the record and add the kept and malformed-`kept` cases
  (as T8's), and in `change_agent_test.dart` add `a move whose old conversation was kept says so` →
  `Switched. <reason>`.
- [ ] **Step 4: Run** `cd mobile && env -u TMUX flutter test test/phone_delete_agent_test.dart test/state/purge_agent_test.dart test/state/change_agent_test.dart test/phone_edge/focus_behavior_test.dart && flutter analyze`.
- [ ] **Step 5: Commit** red, then green.

---

## Verification

**Local gates.** `python3 scripts/local-checks.py --list cli/src/lib/purgeAgentService.ts cli/src/engines/transcriptBindings.ts cli/src/engines/kit/sessionLocation.ts cli/src/engines/identities.ts cli/src/core/agents/lifecycle.ts cli/src/agentClient/commands.ts cli/e2e/ends.e2e.ts desktop/lib/state/app_state.dart desktop/lib/widgets/delete_harness_dialog.dart mobile/lib/state/app_state.dart mobile/lib/phone/delete_agent.dart`
lists one: `cli-core`, `npm run test:core` in `cli` (100% per file on `src/core`, so `lifecycle.ts`). Run
`python3 scripts/local-checks.py --run` from a clean tree at the final commit and paste its output into the PR body
before the push that marks it ready.

**PR CI** runs the CLI, Desktop and mobile Linux suites, and `linux-e2e` runs `e2e/ends.e2e.ts` (changed) and
`e2e/hookWait.e2e.ts` (selected by `transcriptBindings.ts`) on Linux.

**End-to-end checks** (tester, per [isolated end-to-end testing](../development.md#isolated-end-to-end-testing)):

1. **The purge's end-to-end files on macOS** (this Mac; `linux-e2e` covers Linux):
   `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/ends.e2e.ts e2e/workspacesFolders.e2e.ts e2e/serviceProcesses.e2e.ts e2e/agentBrowser.e2e.ts`
   as a background command. Each file starts its own daemon under throwaway homes and data folders, a private tmux
   server, fake Claude Code and Codex, and the in-memory backend: never port 18473, the real `~/.claude` or `~/.codex`,
   or production. Pass: every case green; in `ends.e2e.ts` the gone-folder Claude Code harness deletes with no `kept`,
   and the changed transcript is kept with its path named and still reads `'{'`. No GitHub workflow is started for
   this: PR CI's `linux-e2e` is the Linux run, and the full **CLI end to end** run is not needed (the other purge
   callers are the files above).
2. **Windows: the purge's unit specs on a Windows 11 test machine** (x64 or arm64), from a checkout at the final head:
   `cd cli && npx vitest run src/lib/purgeAgentService.spec.ts src/lib/nativeHistoryDeletion.spec.ts src/lib/nativeHistoryAuthority.spec.ts src/engines/transcriptBindings.spec.ts src/engines/kit/sessionLocation.spec.ts`.
   Pass: green, cases the specs skip on `win32` listed. Ask the PM before starting the shared machine; one VM at a
   time. PR CI's `windows-e2e` is not selected by these paths and `windows.yml` does not run these specs, so this is
   the only Windows evidence; proposal for later PRs: add these five specs to `windows.yml`'s `WINDOWS_SPECS`.
3. **Desktop on macOS:** `cd desktop && flutter test test/delete_harness_dialog_test.dart test/agent_purge_state_test.dart`
   (PR CI runs them on Linux; the local gates name no Desktop check for these paths). The person's view in the real
   app (the dialog's `Deleted. …` notice, for the PR's screenshot) **needs the user**: the app talks only to the daemon
   on the fixed port 18473, the person's own, which a tester never replaces.
4. **The phone:** PR CI's mobile suite runs T9's tests. A check on a real phone needs a signed-in test account against
   a disposable backend: **needs the user**, optional.

None of these touches production, a real account, or the person's daemon or engine homes. After release (not part of
this PR's checks), the PM deletes the remaining 112 harnesses on the Mac where they were found.

## Open questions

1. **Name rule for engines with no declared layout.** Only Antigravity, Copilot, Cursor and Grok declare a
   `TranscriptLocation`. The plan names those by their layout and keeps today's id-in-name forms for Claude Code,
   Codex, Amp, Muse, Pi, Oh My Pi and Command Code (it only moves them into `transcriptNamedFor`). Declaring a layout
   for each of those is a larger change. Default: as planned.
2. **Refusals outside Ken's three.** The plan keeps these as today, nothing deleted unless said: a stale request (the
   record changed or is gone, the review expired or was replaced, the harness changed while being reviewed); Harness's
   own part failing (told lines while the agent cleanup is down, before anything is deleted; a creation receipt, after
   the conversation and checkpoints went, retried as today; a checkpoint file not as reviewed); 64 open reviews; a
   worktree choice or a failed worktree removal (the Monitor's option). Default: keep them.
3. **The kept line for other conversation folders.** Copilot's `session-state/<id>/`, Grok's `sessions/<group>/<id>/`,
   Muse's `<id>/` and Cursor's `agent-transcripts/<id>/` may hold more than the transcript the purge erases, and say
   nothing today. The spec names Antigravity only; the plan adds the line for a layout whose transcript sits deeper
   than its conversation folder (Antigravity alone). Default: Antigravity only.
4. **The Harness Monitor** (`store/agents/harness-monitor/viewer/app.js`, `lib/actions.mjs`) also calls `agent_purge`,
   ignores `kept` and says "Session data deleted". The spec's item 5 names Desktop and mobile. Add one small task for
   the Monitor's message and its test? Default proposal: yes, same cause.
5. **Item 1 does not reproduce.** On this base, `harness delete` already finds a harness stopped 30 days ago (a probe
   in `commands.spec.ts`: found, reviewed, deleted, exit 0): `target()` reads `agents_list` with `includeStopped`, which
   has no age window; only `ps --all` (`rowsOf`, `model.ts:237`) has the 7 days. T7 adds the spec's tests as guards
   with no code change. If the run's log shows `UNKNOWN_HARNESS` for a name, the PM's exact command would say where it
   came from.

## PM answers (2026-12-08)

1. As planned. 2. Request-validity refusals stay as today. 3. Antigravity only. 4. Yes: Task 10, the Harness Monitor
says what was kept (store/agents/harness-monitor: relay `kept` and show `Deleted. <reasons>` in its existing message),
with its test. 5. The PM's failing command: `harness delete <id> --json` outside a pane, for three Terminal harnesses
(engine `terminal`, no sessionId) stopped about 2.5 months: `UNKNOWN_HARNESS`. Task 7 reproduces that case and fixes
it with a red test if it can; otherwise it stays guard tests. T8 and T9 tests click through as a person does.
Windows check: on the Dell x64 tester (ask the PM first, one tester at a time).

