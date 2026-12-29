# Trusted-state files on Windows (#4919) Implementation Plan

> **For agentic workers:** execute with [docs/joining.md](../joining.md) phase 3, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** On Windows, every trusted-state check that Windows reaches trusts a file or folder by where it is
(`requireWindowsStateFile`, or the same rule for a folder), not by POSIX mode and owner; the five purge specs pass on
Windows and run in `windows.yml`.

**Architecture:** Each reached check takes `platform: NodeJS.Platform = hostPlatform()` as its last parameter, as
`inspectJournalEntry` does. On `'win32'` its type check stays and its mode and owner tests are replaced by the location
rule of `cli/src/lib/secureState.ts`; a refusal throws the check's own error. POSIX code paths do not change. The purge
specs close the SQLite handles their reads left open before removing their temp folder, and skip, with the reason, each
case Windows cannot hold.

**Tech Stack:** TypeScript on Node 24, vitest; Windows 11 x64 (the Dell) and GitHub's Windows runners (`windows.yml`).

**Spec:** [docs/plans/2026-12-09-windows-trusted-state-design.md](2026-12-09-windows-trusted-state-design.md)

## Global Constraints

- One way on Windows: `requireWindowsStateFile(file)` for a file, `requireWindowsStateDirectory(directory)` (Task 2) for
  a folder, both in `cli/src/lib/secureState.ts`. No ACL read, no `icacls`, no new helper.
- The platform is decided by `hostPlatform()` (`cli/src/engines/kit/windowsFiles.ts`), passed as a defaulted last
  parameter, so POSIX-hosted specs test both branches. Callers keep calling without it.
- POSIX checks are unchanged: every existing mode and owner test still refuses.
- On Windows the type check stays where the check made it (an `lstat`-based `isFile()`/`isDirectory()` still refuses
  a link or junction); sizes, limits, stamps, deadlines and reads are unchanged.
- A Windows refusal throws the check's existing error, never `requireWindows…`'s own message: no path, no errno.
- No file joins the core's process: `secureState.ts` and `windowsFiles.ts` are already in
  `cli/src/architecture.coreFiles.txt`.
- The checks that already have a Windows branch or skip the mode test on win32 (listed under Task 1) are not changed:
  the spec's goal names the POSIX-only ones.
- Specs: no retry, wait or sleep. A case Windows cannot hold: `it.skipIf(process.platform === 'win32')`, with a
  comment line above naming why, as `cli/src/lib/nativeHistoryDeletion.spec.ts:386` does.
- Comments say why, in plain sentences, naming #4919 or the Dell run where it explains the code.
- Platforms: Windows (the fix); macOS and Linux (unchanged, still tested).

## Review Focus

1. A data folder outside the profile (`ADAPTER_DATA_DIR=D:\harness`) is a state root: what Harness keeps there is
   trusted. Test: Task 3 (a), whose catalog sits outside the stubbed profile; Task 4 (a); Task 5.
2. A path through a link or junction whose real path stays inside the roots is trusted; one whose real path leaves
   them is refused. Test: Task 2, Task 3 (d).
3. A read-only file (NTFS reports `0o100444`; a backup tool or a person set it) is trusted on Windows. Test: Task 3 (b).
4. A file swapped for another between the location check and the open is refused: the stamps still tie the opened
   file to the checked one. Test: Task 3 (e).
5. A Windows refusal says the check's own words and names no path. Test: Task 3 (c); each task asserts its own error.

---

### Task 1: Which checks Windows reaches, and the Dell run before

The trace (the spec's first task) is done here; the PR's "Which checks Windows reaches" section is this table, and the
final review re-checks each row. What the code could not settle runs on the Dell in this task.

**Reached by Windows, changed:**

| Check | Evidence | Task |
|---|---|---|
| `engines/kit/homeCatalog.ts:34` `inspect` (`mode & 0o022`, uid) | Dell: 39 of the 69 failures hold on its error first. Read by `lib/engineHomes.ts` (`readAdoptedHomes`, `nativeSessionRoots`) in the core, no platform guard | 3 |
| `engines/kit/homeAdoption.ts:36` `inspectJournalEntry` | On win32 it checks the type only and trusts the place by a comment. `lib/engineHomes.ts` adopt and read, in the core | 4 |
| `lib/handoffFiles.ts:29-31` (`0o077` receipts, `0o022` git files); `lib/handoffPublication.ts:90` (folders, `0o022`) | The handoff service (Windows runs services in the core's process) → `core/handoffPublication.ts:127` → `publishHandoff`; `lib/handoffGit.ts:14`, `lib/agentHandoff.ts:734`. No platform guard: a repository's `.git/info/exclude` holds every handoff on Windows today | 5 |
| `lib/publishedGridConfig.ts:17` `privateDirectory` (`mode !== 0o700`) | `core/main.ts:2567,2896` → `lib/launchOverrides.ts:250`, for a native launch (Windows: `createWindowsInstallations`, `core/main.ts:2559`) of Codex on a grid model (`lib/gridLaunch.ts:374`). `lib/windows/directorySync.spec.ts:98` skips this case on real Windows naming an earlier route-walk failure (#1470): step 3 settles it | 6 |
| `lib/sessionCheckpoint.ts:215` reuse test (`mode === 0o600`) | `sessionCheckpoints` (core) at each close. On Windows it never reuses a checkpoint: every close copies the transcript again | 7 |

**Not reached, unchanged (the PR names each):**

| Check | Why Windows never reaches it |
|---|---|
| `engines/kit/nativeInstall.ts:70,98` | `core/main.ts:2559` takes `createWindowsInstallations` on win32 |
| `lib/nativeProcessImages.ts:68,77` | `nativeProcessImages` returns at once off darwin (`:213`) |
| `services/devicesListener.ts:192` | the non-Windows branch; Windows opens the pipe with the daemon token (`:180`) |
| `lib/shellContextReply.ts:20,24,33` | FIFOs a Harness shell makes; Windows has no Harness shell (`tui/src/shell_picker.rs:130`) |
| Unix socket checks: `lib/daemonEndpoint.ts:34`, `lib/localTransport.ts:111`, `lib/connectors/mcpShimSource.ts:52`, `engines/kit/pluginFetch.ts:20`, `hook/notify.mjs:333,361` | Windows uses pipes: `daemonEndpoint.ts:22`; `unixSocketPath` is null on win32 (`lib/localSocket.ts:94`), so a plugin gets no socket; the shim takes `--pipe` |

Already Windows-aware, unchanged: `secureState.ts` (`inspectSteps`, `secureStateDirectory`), `registryPersistence.ts`,
`hookAuth.ts`, `windows/pipeAuth.ts`, `daemonSpawnLock.ts`, `apiConnectionMetadata.ts`, `connectors/store.ts`,
`codexProfiles.ts`, `machineMcp.ts`, `agentClient/program.ts`, both `resumeRepairs.ts`, `mcpShimSource.ts:76`,
`devices/pluginFolder.ts`, `devices/dialSkill.ts`, `agentTmp.ts` (its sweep is off on win32). Owner-only tests behind
`typeof process.getuid === 'function'` (no test on Windows, no refusal): `transcriptBindings.ts:82,136`,
`kit/nativeFiles.ts:70`, `nativeHandoffRead.ts:35`, `nativeHistoryEvidence.ts:61`, `kit/resumeRepair.ts:253`,
`kit/nativeHookFiles.ts:129`, `cursor/subagent.ts:82`, `purgeAgentService.ts:77`. Not Harness's state (another app's
socket or process): `cable/hosts/*`, `cable/portAccess.ts`.

**Role:** tester (docs/joining.md), on the Dell, in the PM's turn. **Files:** none; no commit. **Depends on:** none.
**Effort:** medium.

- [ ] **Step 1:** Dell run of the five specs at base `13207ffda6`, as Verification V1 says. Expected about 69 failed of
  174 as in `h4901-vitest2.clean.log` (#4916's head `3db52dd25d`, whose five specs and the modules they drive are
  identical to `13207ffda6`), less the 8 real-git cases if V1's layout was their cause.
- [ ] **Step 2:** In the Dell copy only, remove `.skipIf(REAL_WINDOWS)` from the two cases at
  `cli/src/lib/windows/directorySync.spec.ts:91,98` and run that spec. The grid case failing with "the generated
  configuration directory is not private": `privateDirectory` is reached, Task 6 proceeds. Failing before it (the route
  walk its comment names): not reached, Task 6 is dropped and the PR names it here.
- [ ] **Step 3:** Numbers before (V4).
- [ ] **Report:** counts, each failing case with its first error line, step 2's two results, the numbers.

### Task 2: The folder rule, exported

**Files:**
- Modify: `cli/src/lib/secureState.ts` (`requireInsideWindowsRoots` :154, `secureWindowsStateDirectory` :194)
- Test: `cli/src/lib/secureState.spec.ts` (beside `describe.skipIf(WINDOWS)('requireWindowsStateFile')`, :265),
  `cli/src/lib/windows/stateFile.real.spec.ts`

**Interfaces:**
- Produces: `export function requireWindowsStateDirectory(directory: string): void`: throws unless the real path of
  [directory] is one of `windowsStateRoots()` or below one, with today's directory refusal ("state directory … is
  outside your user profile …"); a realpath failure (ENOENT) is thrown as it is. A folder that is itself a link is not
  refused here: each caller's `lstat` type check does that.

**Depends on:** none. **Effort:** high.

- [ ] **Step 1: Write the failing tests.** `secureState.spec.ts`, `describe.skipIf(WINDOWS)('requireWindowsStateDirectory')`,
  `it('takes a folder inside the state roots, also through a link that stays inside, and refuses one outside or whose link leaves')`:
  with `ADAPTER_DATA_DIR` = a `mkdtempSync('/tmp/secure-dir-')` folder: the folder itself and `joined` (a symlink to its
  `sub`) do not throw; a `/tmp/secure-outside-` folder throws `/outside your user profile/`; `leaves` (a symlink in the
  folder to that outside folder) throws `/outside your user profile/`; a missing name throws `/ENOENT/`.
  `stateFile.real.spec.ts` (Windows only): `it('a state folder is taken through a junction inside the profile, and refused through one to the Windows folder')`.
- [ ] **Step 2:** `cd cli && npx vitest run src/lib/secureState.spec.ts -t requireWindowsStateDirectory`. Expected: FAIL,
  `requireWindowsStateDirectory is not a function`.
- [ ] **Step 3:** Export it as `requireInsideWindowsRoots(directory, 'directory')`; `secureWindowsStateDirectory` calls it.
- [ ] **Step 4:** `cd cli && npx vitest run src/lib/secureState.spec.ts`. Expected: PASS.
- [ ] **Step 5:** Commit the test alone first (red), then the code.

### Task 3: The legacy engine-home catalog

**Files:**
- Modify: `cli/src/engines/kit/homeCatalog.ts` (`inspect` :34, `readHomeCatalog` :77)
- Test: `cli/src/engines/kit/homeCatalog.spec.ts`

**Interfaces:**
- Consumes: `requireWindowsStateFile(file: string): void` (`secureState.ts:164`); `hostPlatform()` (`windowsFiles.ts:14`).
- Produces: `readHomeCatalog(file: string, platform: NodeJS.Platform = hostPlatform()): HomeCatalogRead`.

On win32, `inspect` keeps `isFile()` and the byte limit and drops the uid and mode tests; once, after the `lstatSync`
inspect and before the open, `requireWindowsStateFile(file)`, any throw becoming
`unavailable('has an unsafe owner, type or write permission')`. The stamp checks that follow tie the opened file to
the checked one.

**Depends on:** none. **Effort:** xhigh.

- [ ] **Step 1: Write the failing tests**, `describe('the catalog on Windows')`, with a helper that makes the mocked
  `lstatSync`/`fstatSync` answer as NTFS does for the real file (`mode` `0o100666` unless given, `uid` 0). The
  catalog is `path('data', …)` and `HOME` is `path('home')`, so the data folder is a root outside the profile.
  - (a) `it('reads a catalog NTFS reports with no owner and every write bit, in a data folder outside the profile, on Windows only')`:
    `write({ codex: [path('a')] })`; `readHomeCatalog(catalog(), 'win32').homes` equals `{ claude: [], codex: [path('a')] }`;
    `readHomeCatalog(catalog(), 'linux')` throws `/unsafe owner, type or write permission/`.
  - (b) `it('reads a read-only catalog on Windows')`: mode `0o100444`, reads.
  - (c) `it('refuses on Windows a catalog outside the profile and the data folder, or one that is a link, in its own words')`:
    `ADAPTER_DATA_DIR` stubbed to `path('other')`: throws `/unsafe owner, type or write permission/`, and the message
    does not contain `root`; a symlink to the catalog read as the catalog: throws the same.
  - (d) `it('takes on Windows a catalog through a folder link that stays inside, and refuses one whose real path leaves')`:
    `path('home', 'data-link')` → `path('data')` reads; `path('data', 'out')` → `path('outside')` holding a catalog throws.
  - (e) `it('refuses on Windows a catalog replaced between its location check and its open')`: `openSync` once renames the
    catalog aside and writes another of the same size before opening; throws `'changed before it could be opened'`.
- [ ] **Step 2:** `cd cli && npx vitest run src/engines/kit/homeCatalog.spec.ts -t "on Windows"`. Expected: FAIL, (a),
  (b) and (d) throw "unsafe owner, type or write permission" on win32.
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** `cd cli && npx vitest run src/engines/kit/homeCatalog.spec.ts src/engines/kit/homeAdoption.spec.ts src/lib/engineHomes.spec.ts`. Expected: PASS.
- [ ] **Step 5:** Commit red, then green.

The spec's case "a legacy catalog in a Windows data folder is read, so a Claude Code transcript is erased on delete" is
`nativeHistoryDeletion.spec.ts` "erases a Claude Code transcript unlinked" on Windows: red in Task 1's run, green in
Task 9's and in the PR's `windows.yml` run.

### Task 4: The adoption journal

**Files:**
- Modify: `cli/src/engines/kit/homeAdoption.ts` (`inspectJournalEntry` and its comment :29-42; each `inspect(` call: :66,
  :137, :148, :239, :249, :256)
- Test: `cli/src/engines/kit/homeAdoption.spec.ts` ("the adoption journal on Windows", :354)

**Interfaces:**
- Consumes: `requireWindowsStateFile`; `requireWindowsStateDirectory` (Task 2).
- Produces: `inspectJournalEntry(path: string, info: BigIntStats, directory = false, platform: NodeJS.Platform = hostPlatform()): void`.

The type check stays on both. On win32: `directory ? requireWindowsStateDirectory(path) : requireWindowsStateFile(path)`,
any throw becoming `unavailable('has an unsafe owner, type or write permission')`. Each internal call passes the entry's
own path: `read` its file; `names` the folder and `join(directory, '.staging')`; `syncDirectory` the folder it opened
(not an ancestor); `directory` the path it `lstat`ed.

**Depends on:** Task 2. **Effort:** xhigh.

- [ ] **Step 1: Write the failing tests.**
  - (a) The existing "trusts a file and folder NTFS reports …" with real paths in a temp folder `ADAPTER_DATA_DIR` names.
  - (b) `it('refuses on Windows a journal file or folder outside the profile and the data folder')`: throws
    `/unsafe owner, type or write permission/`.
  - (c) "still refuses a link or junction on Windows", given a path.
  - (d) `it('checks each journal entry where it is, on Windows')`: `vi.doMock('./windowsFiles.js')` with `hostPlatform`
    returning `'win32'` and `vi.doMock('../../lib/secureState.js')` with the two `requireWindows…` wrapped in pass-through
    `vi.fn`s, then `vi.resetModules()`; `ADAPTER_DATA_DIR` names the journal's temp folder.
    `adopt({ claude: [], codex: ['C:\\new'] })` (a Windows home: `homeIsAbsolute` follows the platform), then
    `readAdoptedHomes(file)`: the file check was called with `join(file + '.adoptions', '000.json')`
    and `file + '.adopted'`, the folder check with `file + '.adoptions'`. The file check made to throw once:
    `readAdoptedHomes(file)` throws "the saved engine-home adoption journal has an unsafe owner, type or write permission".
- [ ] **Step 2:** `cd cli && npx vitest run src/engines/kit/homeAdoption.spec.ts -t "on Windows"`. Expected: FAIL, (b)
  does not throw and (d)'s checks are never called.
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** `cd cli && npx vitest run src/engines/kit/homeAdoption.spec.ts src/engines/kit/homeAdoption.process.spec.ts src/lib/engineHomes.spec.ts`. Expected: PASS.
- [ ] **Step 5:** Commit red, then green.

### Task 5: Handoff receipts, git files and receipt folders

**Files:**
- Modify: `cli/src/lib/handoffFiles.ts` (`readHandoffFile` :19-43), `cli/src/lib/handoffPublication.ts` (`directory` :85-93)
- Test: `cli/src/lib/handoffFiles.spec.ts`; Create: `cli/src/lib/handoffPublication.spec.ts`

**Interfaces:**
- Consumes: `requireWindowsStateFile`; `requireWindowsStateDirectory` (Task 2).
- Produces: `readHandoffFile(path: string, limit: number, privateMode = false, platform: NodeJS.Platform = hostPlatform())`
  (same return); `export function handoffDirectoryTrusted(path: string, info: Stats, platform: NodeJS.Platform = hostPlatform()): boolean`,
  which `directory` uses in place of its test at :90.

On win32, `readHandoffFile` keeps the type, key, size and `nlink` tests and replaces the owner and mode tests with
`requireWindowsStateFile(path)`, any throw becoming `hold()`; `handoffDirectoryTrusted` is `info.isDirectory()` and
`requireWindowsStateDirectory(path)` not throwing. The `privateMode = false` reads are the project's git files: open
question 1 decides their Windows rule; this plan follows the spec's text (the same location rule) until it is answered.

**Depends on:** Task 2. **Effort:** xhigh.

- [ ] **Step 1: Write the failing tests.** `handoffFiles.spec.ts`, with `fstatSync` answering NTFS's view on every call
  (`mode` `0o100666n`, `uid` `0n`): `it('reads on Windows a receipt NTFS reports with no owner and every write bit, in the data folder')`
  (`ADAPTER_DATA_DIR` = `root`: `readHandoffFile(path, 1024, true, 'win32').text` is the receipt; `'linux'` throws);
  `it('refuses on Windows a receipt outside the profile and the data folder')` (`ADAPTER_DATA_DIR` and `HOME` elsewhere:
  throws `HandoffError` `HANDOFF_UNAVAILABLE`). `handoffPublication.spec.ts`: `handoffDirectoryTrusted` of a `0o775`
  folder in the data folder is true on `'win32'` and false on `'linux'`; outside the roots false on `'win32'`; a symlink's
  `lstat` false on both.
- [ ] **Step 2:** `cd cli && npx vitest run src/lib/handoffFiles.spec.ts src/lib/handoffPublication.spec.ts`. Expected:
  FAIL (win32 still refuses on mode; `handoffDirectoryTrusted` is not exported).
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** `cd cli && npx vitest run src/lib/handoffFiles.spec.ts src/lib/handoffPublication.spec.ts src/core/handoffPublication.spec.ts src/core/handoffPublication.native.spec.ts src/lib/agentHandoff.spec.ts`. Expected: PASS.
- [ ] **Step 5:** Commit red, then green.

### Task 6: The grid launch configuration folder

**Files:**
- Modify: `cli/src/lib/publishedGridConfig.ts` (`privateDirectory` :14-20)
- Test: `cli/src/lib/publishedGridConfig.spec.ts`

**Interfaces:**
- Consumes: `requireWindowsStateDirectory` (Task 2).
- Produces: `export function privateDirectory(path: string, create = true, platform: NodeJS.Platform = hostPlatform()): void`.

On win32 the `lstat` `isDirectory()` stays and the mode and owner tests are replaced by
`requireWindowsStateDirectory(path)`, any throw becoming
`new HookPreparationHeld('the generated configuration directory is not private')`.

**Depends on:** Task 1 (step 2: dropped if not reached), Task 2. **Effort:** high.

- [ ] **Step 1: Write the failing tests.** `it('takes on Windows a configuration folder in the data folder whatever its mode')`
  (a `0o755` folder under `ADAPTER_DATA_DIR`: no throw on `'win32'`, "not private" on `'linux'`);
  `it('refuses on Windows a configuration folder outside the profile and the data folder, or a link')`.
- [ ] **Step 2:** `cd cli && npx vitest run src/lib/publishedGridConfig.spec.ts -t "on Windows"`. Expected: FAIL.
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** `cd cli && npx vitest run src/lib/publishedGridConfig.spec.ts src/lib/gridConfigCompatibility.golden.spec.ts`. Expected: PASS.
- [ ] **Step 5:** Commit red, then green.

### Task 7: Reusing a session checkpoint

**Files:**
- Modify: `cli/src/lib/sessionCheckpoint.ts` (the reuse condition :207-216)
- Test: `cli/src/lib/sessionCheckpoint.spec.ts`

**Interfaces:**
- Consumes: `requireWindowsStateFile`.
- Produces: `export function reusableCheckpointFile(path: string, info: Stats | null, platform: NodeJS.Platform = hostPlatform()): boolean`:
  `info?.isFile()` and `info.nlink === 1` on both; POSIX `(info.mode & 0o777) === 0o600`; win32
  `requireWindowsStateFile(path)` not throwing. The reuse condition calls it with `join(this.directory, previous.file)`
  and the `lstat` it already has.

**Depends on:** none. **Effort:** high.

- [ ] **Step 1: Write the failing test.** `it('reuses on Windows a checkpoint file NTFS reports with every write bit, in the data folder')`:
  a `0o644` file under `ADAPTER_DATA_DIR`: true on `'win32'`, false on `'linux'`; outside the roots false on `'win32'`;
  a symlink's `lstat` false; a file with a second hard link false.
- [ ] **Step 2:** `cd cli && npx vitest run src/lib/sessionCheckpoint.spec.ts -t "on Windows"`. Expected: FAIL, not exported.
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** `cd cli && npx vitest run src/lib/sessionCheckpoint.spec.ts src/lib/sessionCheckpoint.sqlite.spec.ts`. Expected: PASS.
- [ ] **Step 5:** Commit red, then green.

### Task 8: The purge spec closes the SQLite handles its reads opened

**Files:** `cli/src/lib/purgeAgentService.spec.ts` (`afterEach` :56); any other of the five specs that reads a SQLite
store (look for `sqlite` and `.db` in them; none known).

`inspectNativeHistory` reads the Hermes and OpenCode stores through the cached read-only handles of
`lib/sqliteBuiltin.ts` (`readBuiltin`), which stay open until closed, and Windows does not remove a folder holding an
open file: the 8 "shared native databases" cases fail in `afterEach` with EPERM on `rm`. Call `closeSqliteHandles()`
(`sqliteBuiltin.ts:167`) before `rmSync(root, …)`, as `core/agents/close.spec.ts:187` does.

**Test:** none on macOS or Linux (POSIX removes a folder with open files). Red: Task 1's Dell run; green: Task 9's.
One commit. **Depends on:** none. **Effort:** medium.

### Task 9: The five purge specs pass on Windows

**Files:** `cli/src/lib/purgeAgentService.spec.ts`, `cli/src/lib/nativeHistoryDeletion.spec.ts`,
`cli/src/lib/nativeHistoryAuthority.spec.ts`, `cli/src/engines/transcriptBindings.spec.ts`,
`cli/src/engines/kit/sessionLocation.spec.ts`, `cli/src/lib/windows/directorySync.spec.ts` (the skips at :91, :98).

**Test:** the Dell run (V2) is the red and the green; one commit per cause, each naming its Dell result.
**Depends on:** Task 3, Task 4, Task 6 (or its drop), Task 8. **Effort:** high.

The 69 failures of `h4901-vitest2.clean.log`, by cause:

| Cause | Cases | Action |
|---|---|---|
| The catalog refused (Task 3) | 39: transcriptBindings 25 (all but the two below); nativeHistoryAuthority 7; nativeHistoryDeletion 7 ("cannot lend…", "keeps both files…", "keeps history when shared conversation changes…", the three Claude Code cases kept as "could not verify", "a read failure at the erase…") | green after Task 3; one that then fails is classified again below |
| A SQLite handle open at `rm` (Task 8) | purgeAgentService "shared native databases": 8 | green after Task 8 |
| Real git with the profile inside the copied repository | purgeAgentService "workspace inspection…" (`main` for `folder`) and "deletes both real selected stores…"; nativeHistoryDeletion "deletes real Pi history…" ×4, "keeps Pi history through failed removal…", "…unavailable header…": 8 | #4916's run put the profile in `h4901-801683\home`, inside the copy rooted at `h4901-801683` (vitest ran in `h4901-801683\cli`), so git took every temp folder for that repository's. Rerun with V1's layout; one that still fails: diagnose |
| Windows refuses every link (`kit/nativePaths.ts` `walkWindows`) | nativeHistoryDeletion "rejects Pi removal authority with …" ×4; transcriptBindings "does not let an unwritten locator borrow…" | skip on Windows with that reason; likewise the catalog-first link cases ("never takes a dangling file/folder link…", "does not authorize a dangling leaf alias…") if they then hold on the link rule |
| No owner on Windows | transcriptBindings "requires owned surviving ancestry…" | its root-fence assertions keep running; its owner assertion becomes a case of its own, skipped on Windows |
| The test assumes `/` | sessionLocation "allows two project links…" | match either separator |
| Linux's `/proc` faked with POSIX paths | sessionLocation "accepts repeated descriptors…", "ignores unrelated descriptors…", "holds a deleted lock…", "holds a descriptor pool that grows…", "rechecks a held conversation descriptor…" | skip on Windows: they test the Linux branch (`sessionLocation.ts:177`), which Windows never runs |
| A new entry not seen in a folder's signature | sessionLocation "does not use a shared directory listing after its root changes", "holds a new process session directory appearing…" | diagnose |

Rules for every failure:
- The test's own POSIX assumption (a separator, `/dev/null`, a path literal): fix the test.
- Windows holds for its own stated reason (a link refused, no owner): skip that case on Windows, with the reason.
- The product acts differently on Windows in a way a person meets (a change not seen, a worktree not offered): stop and
  report it with superpowers:systematic-debugging phase 1 evidence; the PM decides. Never skip it.
- `directorySync.spec.ts`: remove each `REAL_WINDOWS` skip whose case passes on the Dell; otherwise make its comment
  say what still fails.

- [ ] **Step 1:** Dell copy of the branch head holding Tasks 3, 4, 6 and 8; run V2; record each failure.
- [ ] **Step 2:** Act on each per the table and rules; rerun until the five specs and `src/lib/windows/` pass.
- [ ] **Step 3:** `cd cli && npx vitest run` on the six spec files on macOS. Expected: PASS (the skips are Windows-only).
- [ ] **Step 4:** Commit.

### Task 10: The specs in windows.yml, and the Windows rule

**Files:** `.github/workflows/windows.yml` (the first `$paths` list, :217), `scripts/ci-plan.py` (`WINDOWS_SPECS`, :114),
`docs/windows-rules.md` (§3 Files).

- Append `'src/lib/purgeAgentService.spec.ts', 'src/lib/nativeHistoryDeletion.spec.ts', 'src/lib/nativeHistoryAuthority.spec.ts', 'src/engines/transcriptBindings.spec.ts', 'src/engines/kit/sessionLocation.spec.ts'`
  to the list; the same five, `cli/`-prefixed, to `WINDOWS_SPECS`.
- §3 gets one rule: a file's mode and owner say nothing on Windows (Node reports every file `0o100666`, `0o100444`
  read-only, every folder `0o40666`, uid 0, and has no `process.getuid`), so a POSIX check refuses every file: the
  purge kept every Claude Code transcript of a data folder holding the legacy catalog, 61 to 69 of the purge specs
  failed on the Dell (2026-12-08, #4919). Windows trusts a state file or folder by where it is
  (`requireWindowsStateFile`, `requireWindowsStateDirectory`), the platform decided by `hostPlatform()`. Tests: the
  "on Windows" cases of `homeCatalog.spec.ts`, `homeAdoption.spec.ts`, `handoffFiles.spec.ts`,
  `handoffPublication.spec.ts`, `publishedGridConfig.spec.ts`, `sessionCheckpoint.spec.ts`. And one more: a spec's temp
  folder cannot be removed while a SQLite handle in it is open; close the cached readers first (`closeSqliteHandles`).

**Test:** `cd scripts/tests && python3 -m unittest test_ci_plan -v`. Expected: PASS
(`test_the_windows_spec_list_is_windows_ymls` holds the two lists equal). No behavior change: one commit.
**Depends on:** Tasks 3-7 (the rule names their tests), Task 9. **Effort:** medium.

---

## Verification

**V1. Dell, before (Task 1).** Dell x64 (`ssh DELL@172.168.20.15`, office hours, the PM's turn). Copy the tree at
`13207ffda6` (`git archive`, no `.git`) to `<T>\repo`, `<T>` a new folder in DELL's own temp folder; the throwaway
profile is `<T>\home`, a sibling, never inside the copy. In the run's PowerShell: `USERPROFILE` and `HOME` =
`<T>\home`, `APPDATA` = `<T>\home\AppData\Roaming`, `LOCALAPPDATA` = `<T>\home\AppData\Local`, `TEMP` and `TMP` =
`<T>\home\AppData\Local\Temp` (made first), `GIT_CEILING_DIRECTORIES` = `<T>`. Check
`git -C $env:TEMP rev-parse --is-inside-work-tree` fails. Then in `<T>\repo\cli`: `npm ci`;
`npx vitest run src/lib/purgeAgentService.spec.ts src/lib/nativeHistoryDeletion.spec.ts src/lib/nativeHistoryAuthority.spec.ts src/engines/transcriptBindings.spec.ts src/engines/kit/sessionLocation.spec.ts --maxWorkers=1 --reporter=verbose`.
Remove `<T>` by its exact name after. Evidence on file: `h4901-base.clean.log` (main before #4916, `2d12e22c0d`: 61
failed, 71 passed, 5 skipped of 137) and `h4901-vitest2.clean.log` (#4916's head `3db52dd25d`: 69 failed, 100
passed, 5 skipped of 174).

**V2. Dell, after (Task 9, and once more on the final head).** V1 on the branch head, plus `src/lib/windows/` and
`src/lib/secureState.spec.ts`. Expected: 0 failed; each skip has its reason in the log.

**V3. The PR's own `windows.yml` run.** `windows-e2e / windows-pty`, both legs (x64 and ARM64), step "Contract suite
against the real host, and the Windows CLI specs": green, naming the five specs. PR CI selects it: the PR changes
`windows.yml` and `src/lib/windows/`.

**V4. Numbers (the catalog and journal are read on request paths).** On the Dell, with V1's profile: a throwaway
`tsx` script, not committed, times 200 `readAdoptedHomes(<data>\engine-homes.json)` after one warm-up, the data
folder holding a 3-record journal and no legacy catalog; median and p95 in µs, at `13207ffda6` and at the final head.
And once at the final head with a legacy catalog present (at the base it throws). Say if the Dell was busy.

**What PR CI does not run** ([the list](../validation-and-release.md#what-pr-ci-does-not-run)):
- CLI per-file coverage gates: `npm run test:core`, once on the final head on macOS, because the changed modules load
  in the core's process (the spec names it). `python3 scripts/local-checks.py --list` prints `{}` for this branch's
  paths: none is in a gate's area, so it is recorded in the PR as run by the spec's ask.
- The full CLI end-to-end suite: none. No POSIX flow changes; the Windows flows are V2 and V3.
- The rest: none, no area touched.

**Local gates:** `python3 scripts/local-checks.py --list cli/src/lib/secureState.ts cli/src/engines/kit/homeCatalog.ts cli/src/engines/kit/homeAdoption.ts cli/src/lib/handoffFiles.ts cli/src/lib/handoffPublication.ts cli/src/lib/publishedGridConfig.ts cli/src/lib/sessionCheckpoint.ts cli/src/lib/purgeAgentService.spec.ts cli/src/lib/nativeHistoryDeletion.spec.ts cli/src/lib/nativeHistoryAuthority.spec.ts cli/src/engines/transcriptBindings.spec.ts cli/src/engines/kit/sessionLocation.spec.ts cli/src/lib/windows/directorySync.spec.ts .github/workflows/windows.yml scripts/ci-plan.py docs/windows-rules.md`
prints `{}`. Also `cd cli && npm run typecheck` and the changed specs.

No backend, account or production is involved.

## Open questions

1. `readHandoffFile`'s `privateMode = false` reads are the project's git files (`.git` pointers, `commondir`,
   `info/exclude`), not Harness's state. Under the location rule a handoff into a repository outside the profile and the
   data folder (`D:\src\repo`) is held on Windows. Keep the spec's rule for them, or on Windows check only their type
   and that no link is on their path (`NativeFiles` already refuses one there)?
2. Two other Windows holds on the catalog path are not trust checks, so this plan leaves them: (a) a Mac data folder's
   adoption journal holds POSIX homes, which `homeAdoption.ts` `parse` refuses on Windows (`homeIsAbsolute`), so a
   folder copied from a Mac still holds after this fix whenever it carries a journal; (b) a data folder that is itself
   a junction holds every catalog read while the catalog is absent (`homeCatalog.ts` `absent` takes the junction's
   `lstat` for a non-folder). Out of this PR, with the PR claiming only the legacy catalog's read, or in it?

## PM answers (2026-12-09)

1. A project's own git files (the `.git` pointer, `commondir`, `info/exclude`) are checked for their type and for no
   link or junction on their path only; the location rule applies to Harness's own state (receipts, receipt folders).
2. The Mac adoption journal holding Mac home paths, and a data folder that is itself a junction, stay out of scope. The
   PR says only that the legacy catalog is now read, and names those two for the backlog.
