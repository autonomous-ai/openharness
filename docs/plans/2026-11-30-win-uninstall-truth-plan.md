# Windows: uninstall and reinstall tell the truth: implementation plan

> **For agentic workers:** REQUIRED: devcrew phase 3 runs this plan task by task. Each task with a test: a red commit
> (the failing test alone), then the code commit. A task with no failing test is one commit. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Status (2026-11-30, head 1f71f9f9a4):** tasks 8-21 are landed on `fix/win-uninstall-truth`. Item 2 (tasks 1-7) was taken
out of this pull request and its commits are off the branch; the numbers of the others are kept. What is left is the
Verification section.

**Goal:** A start or a reinstall whose daemon did not come up never exits 0, an uninstall that leaves a file never says
it is gone, and uninstall takes out the harness-device plugin Harness turned on.

**Architecture:** One pull request, two items that share files in `lib/uninstall/` alone. Item 1 (tasks 8-15): an
inline removal pass beside the last step, one `lib/startReport.ts` that says whether a started daemon works, exit code 6,
and two checks in install.ps1. Item 3 (tasks 16-21): the engines' own commands, as `harness device claude|codex disable`
runs them, from a new `lib/uninstall/dialPlugin.ts`.

**Tech stack:** TypeScript (Node 22/24), Vitest, Windows PowerShell 5.1, the e2e harness (`IsolatedDaemon`).

**Spec:** [docs/plans/2026-11-30-win-uninstall-truth-design.md](2026-11-30-win-uninstall-truth-design.md)

## Global constraints

- Base `origin/main` aa9e2aea23, branch `fix/win-uninstall-truth`. Run CLI commands from `cli/`.
- `cli/src/architecture.coreFiles.txt` does not change: no core file gains an import that is not a line of it already.
  Two files the core's process loads change, and no other line of that list is in the diff: `lib/computerIdentity.ts`
  (an error class of its own, its message as before) and `engines/kit/hookReview.ts` (`export` added to four helpers, no
  code). `src/core/`, `src/services/`, `src/harnessd/`, `lib/registry.ts` and `lib/daemonState.ts` do not change.
- Decided (orchestrator, 2026-11-30): an engine not found while its plugin is on is a `·` note and exit 0 (item 3);
  `install.ps1 -App` does not run the early check (item 1, a); a failed restart that `harness service install` then repairs
  is exit 0, with both lines printed (item 1, b).
- The dial skill goes only when its text is exactly `DIAL_SKILL`; the `openharness` marketplace only when its source is
  Harness's folder and no other plugin of it is installed. No VS Code, Cursor or Orca plugin. `dial-skill.json`'s
  removal mark is never written by uninstall. Every engine command bounded (15 s a call as today, 120 s for the step).
- `install.ps1`: pure ASCII, Windows PowerShell 5.1, under `irm | iex` and as a file; `-Desktop` keeps exit 0. The line
  `Harness could not be installed. The step that failed: <step>.` and the reason on the next line are read by Desktop
  (`environment_provisioner.dart`) and Harness Device (`install.rs`): their words and order do not change.
- Never "delete it" about `computer-id`: the backend binds this computer by it.
- `atomicWriteFile` does not change; `hn.exe` is not in this pull request; the DELETE_PENDING cause is not hunted.
- Tests: red first, at the layer where the behavior lives; no fixed sleeps (fake clocks and injected waits); never the
  developer's `~/.harness`, `~/.claude`, `~/.codex`, daemon (18473) or tmux. No CPU-hog loops on this Mac.
- No daemon log line carries a path, an id or an error's words (`architecture.failureLogs.spec.ts`). Copy short, docs in
  English, comments say why.
- `CHANGELOG.md` is the provider protocol's and is not touched.

## Review focus

1. install.ps1 under `irm | iex` with `2>&1`: Windows PowerShell 5.1 makes a program's stderr an error record there, and
   `Install-Harness` runs with `Stop`. The end must still be exit 1 with the reason (Verification 7, g).
2. `harness start --restart` while the cause is still there: exit 1 with the sentence again, not "started" (task 10).
3. A second `harness uninstall` after one that left something: the plugin step starts no process and the inline pass
   reports only what is still listed (tasks 14 and 20, `run again`).
4. A config.toml with CRLF, and one reached through a link: only the plugin's tables go, every other byte and the link
   stay (task 16).

---

## Item 1: start, service install and install.ps1

### Task 8: What a started daemon came up as

**Effort:** high. **Depends on:** none.

**Files:** Create `cli/src/lib/startReport.ts`, `cli/src/lib/startReport.spec.ts`.

**Produces:**
```ts
export const START_READ_MS = 1_000
export const SERVICE_READ_MS = 10_000
export type DaemonCame = { works: true } | { works: false; reason: string }
export interface DaemonCameDeps {
  status(pid: number): { state: string; safeMode: string | null } | null   // readStatusFile(HARNESSD_STATUS_FILE, pid)
  marker(): { pid: number; error: string } | null                          // readSafeModeMarker
  now(): number
  sleep(ms: number): Promise<void>
}
export function daemonCame(pid: number, waitMs: number, deps?: DaemonCameDeps): Promise<DaemonCame>
export function nextStep(reason: string, platform: NodeJS.Platform): string
export function notWorkingLines(reason: string, o: { platform: NodeJS.Platform; log: string; tildify(path: string): string }): string[]
export function computerIdSentence(error: { file: string; failure: string }, platform: NodeJS.Platform): string
```
Rules: each read, in order: status with `safeMode !== null` → not working; status `state: 'running'` → works; no status
and a marker whose pid is [pid] → not working (its first line). Otherwise read again every 50 ms until `waitMs` (0 reads
once), then works: a core still starting or restarting is "started". Never the HTTP answer. `reason` `crash-loop` reads
`its core kept crashing`; any other is its first line, the home as `~`.
Copy, exact (stderr, in this order):
```
✗ Harness started, but it cannot work: <reason>.
  <nextStep>
  logs   <log>
```
`nextStep` on win32 for a reason holding the word EPERM, EACCES or EBUSY: ``Restart this computer, then run `harness start`. If it still cannot be opened, check its permissions.``
Any other reason or platform: ``Once it is fixed, run `harness start`.``
`computerIdSentence`: win32 and those three codes: `✗ computer-id cannot be read (EPERM). Restart this computer, then try again. If it still cannot be opened, check its permissions.`;
else `✗ computer-id cannot be read (<code>). Check its permissions, then try again.`

- [x] **Step 1: failing tests** with a fake clock: `listening` then `running` + safeMode → not working at once;
  `running` → works, with no sleep; a core still `starting` → works after exactly `waitMs`, reads bounded (`calls <= waitMs / 50 + 1`);
  `waitMs` 0 → one read, no sleep; no master: the marker's own pid → not working, another pid's → works; a status of
  another master pid is null; the exact lines for EPERM on win32, EPERM on darwin, EISDIR, crash-loop, a two-line reason
  and a reason holding the home; both computer-id sentences; no line holds "delete" or "remove".
- [x] **Step 2: run** `npx vitest run src/lib/startReport.spec.ts` → FAIL. Commit red. **Step 3: implement; run** → PASS. Commit.

### Task 9: An unreadable computer-id is one sentence

**Effort:** medium. **Depends on:** 8.

**Files:** Modify `cli/src/lib/computerIdentity.ts`, `cli/src/lib/commandFailure.ts`. Test
`cli/src/lib/computerIdentity.spec.ts`, `cli/src/lib/commandFailure.spec.ts`.

**Produces:** `export class ComputerIdUnreadable extends Error { constructor(readonly file: string, readonly failure: string) }`,
its message exactly today's (``could not establish a computer id at ${file}: it cannot be read (${failure})``, which
the core's safe-mode reason carries). `readId` throws it. `onError` prints `computerIdSentence` for it, no stack, exit 1.
`daemonState.ts` (a core file) is not touched: the sentence is `commandFailure.ts`'s, which only commands import.

- [x] **Step 1: failing tests:** `'an id file that cannot be read says which file and why, in its own error'` (instance,
  `file`, `failure`, message unchanged); commandFailure: `'says an unreadable computer-id in one sentence, with no stack'`
  (`said.mock.calls` is exactly one call with the sentence). **Step 2: run** both → FAIL. Commit red. **Step 3:
  implement; run** → PASS. Commit.

### Task 10: `harness start` reports what came up

**Effort:** high. **Depends on:** 8, 9.

**Files:** Modify `cli/src/cli.ts`. Test `cli/e2e/cli.e2e.ts`.

Rules:
- One helper, `exitIfNotWorking(pid, waitMs)`: `daemonCame`; not working → `notWorkingLines` on stderr and exit 1 when
  `harness start` is the command, else 0. A module flag set at the top of `startCommand` (as `startedByTheTask` is)
  tells them apart: `login`, `update` and `service uninstall` print the same words and keep their exit codes.
- Called with `START_READ_MS` first thing in `reportStarted`, and with 0 in the three "already running" branches
  (`startCommand` twice, `spawnDaemon`) before their line; with `--repair` after the repair. The `--if-down` "nothing to
  do" answers stay as they are.
- `wantedDaemonIdentity()` ends through `onError` on any throw, so its callers (restartDaemonForIdentity, grid setup,
  new, ensure, remote, and tui's `identity`) say one sentence. `startCommand` does not call it: its comparison catches
  `ComputerIdUnreadable` and takes the running daemon as this sign-in's.

- [x] **Step 1: failing e2e** in `cli.e2e.ts`, `describe` "harness start, stop and status from the installed bundle":
  `it('says a daemon that cannot work, at its start and beside it running, and exits 1')`: `install()`, `rmSync` any
  computer-id, `mkdirSync(join(home, '.harness', 'computer-id'))`; `harness start` → status 1, stderr contains
  `✗ Harness started, but it cannot work: could not establish a computer id` and ``run `harness start` ``; `pidOf` added to
  `seen`; `harness start` again → 1, same sentence, stdout without `already running`; `harness start --restart` → 1, same
  (new pid in `seen`); `harness new` → 1, `✗ computer-id cannot be read (EISDIR)`, output without `    at `; then `rmdirSync` it,
  `harness start --restart` → 0, `● started`.
- [x] **Step 2: run** `TMPDIR=/tmp E2E_BUNDLE=1 npx vitest run --config vitest.e2e.config.ts e2e/cli.e2e.ts -t "cannot work"`
  → FAIL (0, not 1). Commit red. **Step 3: implement; run** the whole file and
  `npx vitest run src/cliCommand.spec.ts src/cliStopFirst.spec.ts src/cliStartEnvironment.spec.ts src/startupOrder.spec.ts src/loginForceRace.spec.ts src/multiUserDaemon.spec.ts`
  → PASS. Commit.

### Task 11: `harness service install` answers 6

**Effort:** high. **Depends on:** 8.

**Files:** Modify `cli/src/lib/serviceCommand.ts`. Test `cli/src/lib/serviceCommand.spec.ts`.

**Produces:** `export const SERVICE_STARTED_NOT_UP = 6`; `ServiceCommandDeps.came?(pid: number, waitMs: number): Promise<DaemonCame>`
(`daemonCame` by default in `serviceCommandDeps`). Task Scheduler only: the task ran and no master came up → today's two
lines and 6; a master up, just started or already running, in safe mode (`SERVICE_READ_MS`) → `notWorkingLines` on
stderr and 6, with neither `✓` nor "nothing to change". 5 and 1 keep their meaning.

- [x] **Step 1: failing tests:** the existing "waits the full time while the task's own start holds the spawn lock" case
  expects 6; `'says a task whose daemon came up in safe mode, and answers 6'` (read asked with 10 000); `'answers 6 over a daemon that already runs in safe mode'`
  (registered `already` and not); `'a daemon still starting after that is up: 0'`; `SERVICE_REGISTERED_NOT_RUNNING` still 5 for
  the two cases that keep it; launchd and systemd ask nothing (`came` not called). **Step 2: run** the spec → FAIL.
  Commit red. **Step 3: implement; run** → PASS. Commit.

### Task 12: install.ps1 refuses before it downloads

**Effort:** high. **Depends on:** none. Shares both files with task 13.

**Files:** Modify `cli/scripts/install.ps1`. Test `cli/src/scripts/installPs1.spec.ts`.

```powershell
$HarnessStartFiles = @('computer-id', 'cli\data\hook-token', 'cli\data\hook-credential')
function Get-HarnessUnreadableFile { param([string]$Root, [int]$Tries = 6, [int]$WaitMs = 500) ... }
```
It answers nothing, or `@{ path; reason }` of the first file that is listed (`[IO.Directory]::GetFileSystemEntries` on
its folder, never `Test-Path` or `File.Exists`: Windows answers those "no" for a name it still lists) and cannot be
opened with `[IO.File]::Open($path, 'Open', 'Read', [IO.FileShare]'ReadWrite, Delete')`, closed at once. The tries are
over the files still refused, all together: at most `($Tries - 1) * $WaitMs` ms of waiting. `Install-Harness`, after
`Get-HarnessPlatform` and before the manifests, in every mode it runs in (`-App` does not go through it): `$step = 'Reading Harness files'`; a file answered throws
`"<path> cannot be opened (<reason>). Restart this computer, then run the installer again. If it still cannot be opened, check its permissions."`
A comment says why the share mode and why the listing.

There is no PowerShell on this Mac. Red and green here are the cases over the source text; the `describe.runIf(windows)`
cases run in `windows-e2e` (`install.ps1` selects x64 and arm64). Nothing else stands in for 5.1.

- [x] **Step 1: failing tests.** As written: `'opens what the daemon cannot start without, before it downloads anything, in every mode'`:
  in `Install-Harness`'s code lines `Get-HarnessUnreadableFile` comes before `Get-HarnessManifests` and is under no
  `if ($Desktop`/`$NoService`; the function holds `ReadWrite, Delete` and `GetFileSystemEntries` and neither `Test-Path` nor
  `::Exists`; the three names are there; the thrown text holds no `delete`. Windows: `it.each` of the three names held
  with `[IO.File]::Open(…, 'None')` in the session → its path; a folder of that name → its path; a file a "daemon" has
  open `ReadWrite` shared → nothing; none listed → nothing; freed while it is tried again → nothing; a whole
  `-Manifest` install with computer-id held → exit 1, stdout has `The step that failed: Reading Harness files.` then the path
  and `Restart this computer`, and no `runtime` folder was made; the same with `-Desktop`.
- [x] **Step 2: run** `npx vitest run src/scripts/installPs1.spec.ts` → the as-written case FAILS. Commit red. **Step 3:
  implement; run** it and `src/asciiOnly.spec.ts` → PASS. Commit.

### Task 13: install.ps1 ends with what happened

**Effort:** high. **Depends on:** 11. Shares both files with task 12.

**Files:** Modify `cli/scripts/install.ps1`. Test `cli/src/scripts/installPs1.spec.ts`.

Rules: `Restart-HarnessDaemon` answers `'did-not-start'` in place of `$true` when `harness start` exits non-zero (its line
stays). `Register-HarnessService` answers `'up'` for exit 0, `'did-not-start'` for exit 6, printing nothing of its own for it
(`harness service install` said why), and nothing for 5 and 1, as today. `Install-Harness` keeps both answers and hands them to
`Complete-HarnessInstall -Version -Root -Restart -Service -Desktop -NoService -Command`, outside the `try`, whose code it returns:
- `-Restart` `did-not-start` and `-Service` `up`: the daemon came up after all. It first prints
  `  Harness is running now: 'harness service install' started it.`, so the person reads both lines (the failed start's, which
  `Restart-HarnessDaemon` printed, then this), then today's closing text and git note, and returns 0.
- else either one `did-not-start`: not started. Without `-Desktop` (`-NoService` too) it prints this and returns 1, with no closing
  text and no git note:
```
Harness <version> is installed, but it did not start.
  Its log: <root>\cli\data\harness.log
  Fix what it says above, then run 'harness start'.
```
  (first line red, as the failure is). With `-Desktop`: the first two lines, then `Write-HarnessDone -Desktop`, and 0.
- else today's closing text and git note, and 0.

The lines must not begin with "Harness could not be installed".
The word is compared on the left (`'did-not-start' -eq $Restart`): `$true -eq 'did-not-start'` is true in PowerShell, and a
restart that worked answers `$true`.

- [x] **Step 1: failing tests.** As written: `SERVICE_STARTED_NOT_UP` imported and 6, `$exit -eq 6` in
  `Register-HarnessService`; the existing `$null = Restart-HarnessDaemon …` case expects `$restart = Restart-HarnessDaemon …`; in
  `Complete-HarnessInstall` `return 1` after the new lines is guarded by `-not $Desktop`, `Write-HarnessDone` comes after that
  return, and the "is running now" line is under `-Restart` `did-not-start` with `-Service` `up`. Windows: the two "does not
  start again" cases answer `did-not-start`; Register: exit 0 → `up`, 6 → `did-not-start` and stdout only what the command said,
  5 and 1 → nothing. Whole installs over a fake `harness.exe` are not possible (the real one runs), so the end is tested
  through `Complete-HarnessInstall`: `it.each` of (restart `did-not-start`, service none), (restart moved, service
  `did-not-start`), (both) → 1 with the three lines and without `installed.`; the first with `-Desktop` → 0 with the first two, with
  `-NoService` → 1; (restart none or moved, service `up` or none) → 0, today's text and no "is running now" line. And
  `'a restart that failed and that service install repaired is exit 0, and says both'`: one session over one fake command whose
  `start` exits 1 and whose `service install` exits 0, `Restart-HarnessDaemon`, `Register-HarnessService` and
  `Complete-HarnessInstall` in turn → 0; stdout has `Harness did not start again on version 1.0.1. Run 'harness start'.`, then
  `Harness is running now: 'harness service install' started it.`, then the closing text, and not `but it did not start`.
  **Step 2: run** → FAIL. Commit red. **Step 3: implement; run** it and `src/asciiOnly.spec.ts` → PASS. Commit.

### Task 14: The inline removal pass

**Effort:** xhigh (deletes a person's files). **Depends on:** none.

**Files:** Modify `cli/src/lib/uninstall/removal.ts`, `docs/windows-rules.md` (section 3). Test
`cli/src/lib/uninstall/removal.spec.ts`, `cli/src/lib/uninstall/removal.real.spec.ts`.

**Produces:**
```ts
/** A path still listed. [code] null: the delete was accepted, and Windows still lists the name. */
export interface StillThere { path: string; code: string | null }
export interface InlineFs { list(dir: string): RootEntry[]; unlink(path: string): void; rmdir(path: string): void; isLink(path: string): boolean; wait(ms: number): void }
export const INLINE_TRIES = 11
export const INLINE_WAIT_MS = 500
export function removeInline(plan: RemovalPlan, o?: { platform?: NodeJS.Platform; home?: string; fs?: InlineFs }): StillThere[]
```
Rules:
- `checkRemovable` first. Every target but the root's own `bin` and `runtime` (first segment, case-blind on win32; a
  `cli\bin` goes). Never the marker, never the root.
- Its own walk, so each leaf's delete has an answer: a link is unlinked (`removeLink`), never entered; a folder that
  became a link on the way (`between(...).some(isLink)`, looked at again at each try) is left, code `ELOOP`.
- What is still there is read from the parent's `list`, after the deletes: a name listed whose delete returned is
  `code: null`, one whose delete threw carries that code; a folder is named only when nothing in it is. `list` throwing
  ENOENT is gone; any other code leaves that folder, with the code. `lstat` decides nothing (`present` reads EPERM as
  gone).
- At most `INLINE_TRIES` tries over what is left, `INLINE_WAIT_MS` between two: about 5 s in all, whatever the number of
  files. Default `fs`: `readdirSync` with types (throwing), `unlinkSync`/`removeLink`, `rmdirSync`, `isLink`, `pauseSync`.

- [x] **Step 1: failing tests**, removal.spec (a real temp tree, and a seam over it): a nested `cli/data/hook-token`
  whose unlink returns and whose name stays listed → exactly `[{ path, code: null }]`, its siblings gone, `wait` called
  10 times with 500; one whose unlink throws EPERM every time → code `EPERM`; EBUSY twice then free → `[]`, two waits; an
  unreadable folder (list EPERM) → that folder; ENOENT everywhere → `[]`; `bin` and `runtime` untouched, `cli/bin` gone;
  marker and root there after; `--keep-data`'s plan leaves `cli/data` and `auth`; a link and a junction-like link removed, far
  side kept; a folder turned into a link between two tries is not entered; a plan with a path outside its root throws and
  removes nothing; `run again` over what is left → the same report, then `[]` once free. removal.real.spec (Windows, a
  throwaway root with the hard name): a file deleted through a handle opened with delete sharing by another process
  (`SetFileInformationByHandle` `FileDispositionInfo`, Add-Type) is reported until that process ends; a file held with no
  sharing → its code; then `[]`.
- [x] **Step 2: run** `npx vitest run src/lib/uninstall/removal.spec.ts` → FAIL. Commit red. **Step 3: implement**, and
  windows-rules.md section 3: **A deleted file's name can stay listed.** What was seen (`STATUS_DELETE_PENDING` on
  `hook-token` at 0.6.87 and `computer-id` at 0.7.3, 2026-11-30, no process held it), every open then fails EPERM, so a
  failed `lstat` or open is never "gone": read the parent's listing. Tests named. **Run** → PASS. Commit.

### Task 15: Uninstall reports what it left

**Effort:** high. **Depends on:** 14. Shares `command.ts`, `command.spec.ts` and `deps.ts` with task 21.

**Files:** Modify `cli/src/lib/uninstall/command.ts`, `cli/src/lib/uninstall/deps.ts`. Test
`cli/src/lib/uninstall/command.spec.ts`.

`UninstallDeps.removeInline(plan: RemovalPlan): StillThere[]`. In `removeFiles`, Windows, only after
`scheduleFinalRemoval` answered ok. Nothing left: today's line. Something left: `· the rest of <root> goes once this command has exited (anything left is listed in <log>)`
and one problem per kind (at most three paths, then `and N more`), so exit 1 and `✗ Harness is uninstalled, except:`:
- `Windows is still deleting <paths>: restart this computer before you install Harness again`
- `could not remove <path> (<code>), <path> (<code>): the last step tries again once this command has exited. If it is still there afterwards, restart this computer`

The file's header comment, step 5, says the files now go in two parts and why.

- [x] **Step 1: failing tests:** default fake `removeInline: () => []` keeps every existing case; `'on Windows, names a file Windows is still deleting, and exits 1'`;
  `'… and one it could not remove, with its code'`; `'names three and counts the rest'`; `'removes nothing inline when the last step did not start'`
  (not called, exit 1 as today); `'calls it after the last step is scheduled'` (order in `calls`); `'macOS and Linux never call it'`;
  `'--keep-data reports its own plan\'s'`. **Step 2: run** → FAIL. Commit red. **Step 3: implement; run**
  `npx vitest run src/lib/uninstall` → PASS. Commit.

---

## Item 3: the harness-device plugin

Facts measured on this Mac, throwaway homes (Claude Code 2.1.332, codex-cli 0.172.0, 2026-11-30): `claude plugin
marketplace list --json` lists `{ name, source: 'directory', path }`; the user settings hold
`extraKnownMarketplaces.openharness.source.path`; `claude plugin marketplace remove openharness` leaves both empty, exit 1 when
it is not there. `codex plugin remove` leaves the `hooks.state` tables and the marketplace; `codex plugin marketplace
remove openharness` takes `[marketplaces.openharness]`.

### Task 16: Codex's trust records go

**Effort:** high. **Depends on:** none.

**Files:** Modify `cli/src/devices/codexPluginTrust.ts`, `cli/src/engines/kit/hookReview.ts` (`export` on `structure`,
`headers`, `tomlKey` and `tablePath`, no code: it is a core file). Test `cli/src/devices/codexPluginTrust.spec.ts`.

**Produces:** `export function removePluginTrust(codexHome: string, io?): { ok: true; removed: number } | { ok: false; kind: 'unreadable' | 'unparsed' | 'unsafe' | 'changed' | 'write' }`,
`io` as `writePluginTrust`'s. A table headed `[hooks.state."harness-device@openharness:…"]` goes whole, whatever fields it
holds, with the blank lines after it, up to the next header; every other byte stays. Any other spelling (inline table,
dotted keys), or a result that does not parse → `unsafe`, nothing written. Missing file → `removed: 0`. Read, checked and
replaced as `writePluginTrust` does: `ConfigChanged` or another text → read again, at most 3 tries.

- [x] **Step 1: failing tests:** two tables of two fields gone and the rest byte for byte; a table with a third field
  gone; `harness-device@other:` and `other@openharness:` kept; the last table in the file; a header inside a multi-line
  string kept; CRLF kept; a linked config.toml edited at its target, the link kept; changed once → its change kept and the
  tables gone; changed three times → `changed`, file untouched; inline form → `unsafe`; not TOML → `unparsed`; EACCES →
  `unreadable`; none there → `removed: 0` and no write. **Step 2: run** → FAIL. Commit red. **Step 3: implement; run** it and
  `src/engines/kit/hookReview.spec.ts src/architecture.spec.ts` → PASS. Commit.

### Task 17: Claude Code's marketplace entry

**Effort:** high. **Depends on:** none.

**Files:** Modify `cli/src/devices/claudePlugin.ts`. Test `cli/src/devices/claudePlugin.spec.ts`.

**Produces:**
```ts
export type MarketplaceOwner = 'harness' | 'own' | 'none'
export function claudeMarketplace(deps: ClaudeDeps, folder: string): Promise<{ ok: true; owner: MarketplaceOwner } | ClaudeFailure>
/** Removes it only when its source is [folder] and no other plugin of it is listed, in any scope. */
export function claudeMarketplaceRemove(deps: ClaudeDeps, folder: string): Promise<{ ok: true; removed: boolean } | ClaudeFailure>
```
`harness`: an entry named `openharness` whose `source` is `directory` and whose `path` is [folder], both by real path. A
list that cannot be read is a failure, never `none`. `LOCAL_MS` a call; on Windows the desktop app's `claude.exe` is asked
nothing (`claudeCodeRun`). Both comments that say "keeps the marketplace" stay true of `claudeDisable`.

- [x] **Step 1: failing tests** with `fakeClaude`: removed (call `plugin marketplace remove openharness`); kept for a GitHub
  source, another folder, `harness@openharness` listed (user, project), no entry; not JSON, a timeout → failure, no
  remove; `no claude` → `none`. **Step 2: run** → FAIL. Commit red. **Step 3: implement; run** → PASS. Commit.

### Task 18: Codex's marketplace entry

**Effort:** high. **Depends on:** none.

**Files:** Modify `cli/src/devices/codexPlugin.ts`. Test `cli/src/devices/codexPlugin.spec.ts`.

**Produces:** `export function codexMarketplaceRemove(deps: CodexPluginDeps, folder: string): Promise<{ ok: true; removed: boolean } | CodexFailure>`:
read from config.toml; `harness`, and no other `plugins` key ending `@openharness` → `plugin marketplace remove openharness`
(`LOCAL_MS`, step `marketplace`); else `removed: false` and no process.

- [x] **Step 1: failing tests:** removed; kept for `own`, `none`, `harness@openharness` in `plugins`; unknown config →
  `config` failure; too old, refused, timed out → failure; nothing run when there is nothing to remove. **Step 2: run**
  → FAIL. Commit red. **Step 3: implement; run** → PASS. Commit.

### Task 19: The dial skill, only as Harness wrote it

**Effort:** medium. **Depends on:** none.

**Files:** Modify `cli/src/devices/dialSkill.ts`. Test `cli/src/devices/dialSkill.spec.ts`.

**Produces:** `export function removeWrittenSkill(skills: string): 'removed' | 'none' | 'edited' | 'theirs' | 'failed'`: `same`
→ removed as `removeSkill` removes; `ours` (Harness's marker, other text) → `edited`, left. `removeSkill` is unchanged.
And `export function claudeMarketplaceNamed(settingsPath: string): boolean`: the user settings hold an
`extraKnownMarketplaces.openharness`, read with the file's own bounded reader (`pluginEntry`'s read, shared); a file that
says nothing is false.

- [x] **Step 1: failing tests:** each outcome; an older release's text → `edited`, its bytes kept; a link at SKILL.md →
  `theirs`; a file of the person's beside it → the folder stays; `claudeMarketplaceNamed` true, and false for no entry,
  no file, a FIFO, not JSON, past 1 MiB. **Step 2: run** → FAIL. Commit red. **Step 3: implement;
  run** → PASS. Commit.

### Task 20: The plugin step

**Effort:** xhigh. **Depends on:** 16, 17, 18, 19.

**Files:** Create `cli/src/lib/uninstall/dialPlugin.ts`, `cli/src/lib/uninstall/dialPlugin.spec.ts`. Modify
`cli/src/devices/dialSkillFiles.ts` (its header comment alone: uninstall writes both records once no daemon runs).

**Produces:**
```ts
export interface DialPluginDeps {
  platform: NodeJS.Platform; dataDir: string; /** Harness's marketplace folder. */ folder: string
  claudeHome: string; codexHome: string
  claudeIn(home: string): ClaudeRun | null; codexIn(home: string): CodexRun | null
  now(): number; tildify(path: string): string
}
export interface DialPluginRemoval { done: string[]; notes: string[]; problems: string[] }
export const DIAL_PLUGIN_STEP_MS = 120_000
export function removeDialPlugin(deps: DialPluginDeps, options: { keepData: boolean }): Promise<DialPluginRemoval>
```
Rules:
- **Claude Code homes:** the default, `dial-setup.json`'s and `dial-skill.json`'s `pluginHomes`, and the parent of each
  recorded Claude skills folder, by real path, each once; one that does not resolve is passed. What is there is read from
  the home's own `settings.json` (`readClaudePlugin`) first: no entry → no process for the plugin. A home other than the
  default whose `plugins/` is the default's (an Orca account's) is turned off (`claudeHomeDisable`, only while on); any
  other is uninstalled (`claudeDisable`, on or off). Shared homes first. One that fails does not keep the next from going.
- **Whose it is:** recorded (`setup.plugin`, or a Claude folder in either record for the default home; the home itself in
  a `pluginHomes` list; its skills folder) → Harness's, whatever the marketplace's source. Not recorded → Harness's only
  when `claudeMarketplace` says `harness`; else kept, a note.
- **Codex homes:** the default, `dial-setup.json`'s `codexPlugin`, and the parent of each recorded Codex skills folder. As
  `codexPluginOff`: only where the marketplace is `harness`, or `none` in a home `codexPlugin` names; the person's own
  marketplace → untouched, a note when the plugin is on. State `absent` → no process. Plugin taken out → `removePluginTrust`.
- **Marketplace entry:** in a home the plugin was taken out of, and where `claudeMarketplaceNamed` or `codexMarketplace`
  says one is there (a read, no process): `claudeMarketplaceRemove` (never in a shared home), `codexMarketplaceRemove`.
- **Skills:** `removeWrittenSkill` in each recorded folder and both default homes' `skills/`, each once.
- **Words:** done: `removed the Harness Device plugin from Claude Code` (` in <home>` when not the default),
  `turned the Harness Device plugin off in <home>`, the same for Codex, `removed Codex's trust records of the Harness Device plugin from <config.toml>`,
  `removed Harness's plugin marketplace from <engine>`, `removed the dial skill from <folder>`. Notes: the person's own plugin
  kept; `left <SKILL.md>: it was edited, so it is yours now`; an engine not found (exit 0). Problems: an engine that
  refused or ran out its time, with the fixed reason word and the command that finishes it
  (`claude plugin uninstall harness-device@openharness`, `codex plugin remove harness-device@openharness`, with
  `CLAUDE_CONFIG_DIR=`/`CODEX_HOME=` when it is not the default); trust records or a skill that could not be removed; the
  records not saved. Never an engine's own line.
- **Bounds:** a home whose turn comes after `DIAL_PLUGIN_STEP_MS` gets the problem line and no process. Nothing throws out.
- **`keepData`:** after the rest, what was taken out leaves both records: `setup.plugin` (default home was on), the Orca
  homes turned off now, the `codexPlugin` homes that were on, the skill folders removed. A home that was off, a skill gone
  or edited, and anything that failed keep theirs. Through `writeSetup`, `writePluginHomes` and
  `writeRemoved(dataDir, engine, <the mark as read>, kept)`; an unread record is never written. Without `keepData` nothing is
  written.

- [x] **Step 1: failing tests** (fake runners that record each call, throwaway homes and data folder): on, off, absent
  (no call at all), for both engines; recorded with a GitHub marketplace → out, marketplace kept; not recorded with
  Harness's folder → out; not recorded with the person's own → kept and said; Codex with its own marketplace → untouched;
  an Orca home off before the default's uninstall, and a failing one that does not stop it; a moved home of its own;
  engine missing; engine failing, refused, timed out → the problem line and the rest done; a clock past the bound → no
  further call; config.toml changed meanwhile; the marketplace kept while `harness@openharness` is installed; the skill
  exact, edited, theirs, shared by both engines (removed once, no failure); the removal mark's bytes unchanged in every
  case; `keepData`: the records after, then `createDialPluginSetup` and `createDialCodexPluginSetup` over them set the plugin
  up again, and not one the person had turned off; records unreadable → a problem, nothing written; `run again` after a
  full pass → no call, empty result.
- [x] **Step 2: run** `npx vitest run src/lib/uninstall/dialPlugin.spec.ts` → FAIL. Commit red. **Step 3: implement; run** → PASS. Commit.

### Task 21: Uninstall runs it

**Effort:** high. **Depends on:** 20. Shares `command.ts`, `command.spec.ts` and `deps.ts` with task 15.

**Files:** Modify `cli/src/lib/uninstall/command.ts`, `cli/src/lib/uninstall/deps.ts`, `docs/cli.md` (the two `harness device
claude` and `codex` rows). Test `cli/src/lib/uninstall/command.spec.ts`. Create `cli/src/lib/uninstall/deps.spec.ts`.

`UninstallDeps.removeDialPlugin(keepData: boolean): Promise<DialPluginRemoval>`, run as its own `step` right after the
hooks: `done` → `✓`, `notes` → `·`, `problems` → problems. Its unexpected error:
`Harness could not take its dial plugin out of Claude Code and Codex (<detail>): run \`claude plugin uninstall harness-device@openharness\` and \`codex plugin remove harness-device@openharness\``.
The question gains `  · removes the Harness Device plugin and the dial skill from Claude Code and Codex, where Harness set them up`
after the hooks' line, and `UNINSTALL_USAGE` names it. `deps.ts` builds it with `claudeRunIn`, `codexRunIn`,
`dirname(env.CLAUDE_PROJECTS_DIR)`, `env.CODEX_HOME`, `env.ADAPTER_DATA_DIR` and `harnessPath('claude-marketplace', home)`, loaded
only when it runs. Order comment at the top of `command.ts` updated. docs/cli.md: one sentence in each row, uninstall
takes both out too.

- [x] **Step 1: failing tests:** the order `[…, 'pty', 'hooks', 'plugin', …, 'files …']` and never before `stop`; the three
  kinds of line and the exit code; a throwing step is one problem and the files still go; `keepData` passed; nothing run
  when the daemon would not stop; the question's line. deps.spec: `uninstallDeps()` in this spec's throwaway home, with
  `CLAUDE_PATH` and `CODEX_PATH` at scripts that record `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `HOME`, plugins on in both: every
  recorded folder is inside the throwaway home, and `realpath` of none is the account's own (`os.userInfo().homedir`).
- [x] **Step 2: run** → FAIL. Commit red. **Step 3: implement; run** `npx vitest run src/lib/uninstall src/architecture.spec.ts src/architecture.environment.spec.ts src/lib/stateWrites.guard.spec.ts src/lib/windows/noWindow.spec.ts`
  → PASS. Commit.

---

## Verification

1. **Unit:** `npm run typecheck` and each task's own files on the final head. No full suite on this Mac: PR CI runs it.
2. **Local receipts: none.** At 1f71f9f9a4 `python3 scripts/local-checks.py --list $(git diff --name-only origin/main...HEAD)`
   answers `{}`: `cli-core` and `cli-resume` were item 2's, and no file of `cli-harnessd`, `cli-portability` or the rest
   changes. Run it again on the final head: a later fix that touches one of their files brings its receipt back, and its
   fence goes into the PR body before the PR is marked ready.
3. **End to end, this Mac** (arm64 Node, fake engines, each daemon in a throwaway home with its own data folder, port and
   tmux server, signed out; the person's daemon 18473, tmux, `~/.claude` and `~/.codex` never touched):
   `cd cli && TMPDIR=/tmp E2E_BUNDLE=1 npx vitest run --config vitest.e2e.config.ts e2e/cli.e2e.ts e2e/twodaemons.e2e.ts e2e/stateFiles.e2e.ts e2e/sandbox.e2e.ts e2e/deviceDialSkill.e2e.ts e2e/deviceCodexAsked.e2e.ts e2e/deviceStartLine.e2e.ts e2e/deviceStopLook.e2e.ts e2e/deviceWithoutApp.e2e.ts`
   Seen: all pass. Why these: the first four run `harness start`; the five `device` files read through what tasks 16 and 19
   moved into shared helpers (`writePluginTrust`'s edit of config.toml, and `pluginEntry`, which the dial plugin's own hook
   reads at every call). By hand on GitHub, when one must be seen on Linux too: **CI**, scope `linux-e2e`, with those
   files, only when the orchestrator hands out the turn.
   The admission and the daemon's hooks files (`hermesAdmission`, `hookWait`, `hookclient`, `hookStatus`, `eagerHooks`,
   `stallHook`) are not run: nothing left in the diff can affect them. No file of the admission, the hook callers, the hook
   server or the hook installers changes; `hookReview.ts` gains the word `export` four times, every function's code as on
   base, and only `removePluginTrust`, which `harness uninstall` alone calls, uses them; `computerIdentity.ts` throws the
   same message, in a class only the commands look for. Nor is the whole **CLI end to end** suite: the core's stop path no
   longer changes.
4. Taken out (a real Claude Code's exit with no prompt): item 2's.
5. **Real engines and the plugin, this Mac.** A tsx script in a scratch folder, throwaway `HOME`, `CLAUDE_CONFIG_DIR`,
   `CODEX_HOME` and data folder, the marketplace written from `carriedClaudePlugin()` of a bundle: add, install and trust
   through the real `claude` and `codex` (no login, no model call), then `removeDialPlugin`, `keepData` false and true. Seen:
   `settings.json` has no `harness-device@openharness` and no `openharness`; config.toml has neither the plugin, the
   marketplace nor a `harness-device@openharness:` table, and every other byte; the skill gone; a second run starts no
   process. Not `harness uninstall` itself on a developer's Mac: its launchd half is unsafe there
   (docs/testing/windows-cli-e2e.md, G7).
6. **A healthy start, before and after (this Mac).** Ten `harness start` / `stop` pairs from the installed bundle in a
   throwaway home, one at a time, base and head: median and worst wall time of `start`. Seen: the median moves by less
   than the time from the pid claim to ready, never by more than 1 s; the numbers go into the PR.
7. **Windows VM (UTM, arm64, `ssh admin@192.168.64.7`), only when the orchestrator hands it out; one VM at a time.** One
   temporary Standard user, made and removed for this; the model stub only, never a real account; Smart App Control,
   Defender and the Dell are not touched; nothing is run under another login. A branch build: `npm run bundle` with
   `ADAPTER_VERSION=<prod>-dev.<sha>`, the head's `harness-pty-windows-arm64` CI artifact, `windows-install-manifest.mjs`,
   `HARNESS_ALLOW_UNSIGNED=1` and `ADAPTER_UPDATE_DISABLE=true` for that user. A held file is simulated: a small program
   that opens a file with delete sharing, marks it deleted (`SetFileInformationByHandle`, `FileDispositionInfo`, not POSIX
   semantics) and keeps the handle, so the name stays listed and every open fails. WMI needs the user at the desktop or a
   batch logon (the same guide, step 3).
   Every check is in the VM's own Windows PowerShell 5.1 (`powershell.exe`), through the real `install.ps1`, whole: never
   `pwsh`, never its functions one by one. A spec stands in only where b or d says so.
   - **a.** Install, start, uninstall, install again, twice: exit 0 each time, `check-uninstall.ps1` says `clean`.
   - **b.** Uninstall with a `cli\data\hook-token` that the holder marked deleted before the uninstall began: exit 1,
     `✗ Harness is uninstalled, except:`, and `could not remove <its path> (EPERM): the last step tries again once this command has exited. If it is still there afterwards, restart this computer`.
     Windows refuses this command's own delete of such a file, so "Windows is still deleting" is not expected here: it is
     only for a delete this command made and Windows accepted, which the specs' seam covers. The same with one held with
     no sharing: the same sentence, `EBUSY` or `EPERM`. Over SSH, where the last step is refused: nothing was removed
     inline.
   - **c.** `computer-id` held, then `hook-token` held: `install.ps1`, plain, `-NoService` and `-Desktop`, exits 1 before any download with
     `The step that failed: Reading Harness files.`; under `irm | iex` the window stays open. `harness start` exits 1 with the
     sentence and the restart step, twice (both files); `harness new` one line, no stack (`computer-id`). Holder ended:
     both work.
   - **d.** A reinstall of another build label while `hook-credential` is held from after the early check (the holder
     started by a wrapper around `harness stop`): exit 1, the three lines, no closing guide; `-Desktop`: exit 0 and the
     lines. Exit 6 from a task that ran and brought nothing up, and a failed restart that service install repairs (both
     lines, exit 0), need the task to run in a signed-in session: only if the VM has one, else the specs stand. Exit 6
     over a daemon already in safe mode needs none: **g** runs it.
   - **f.** `harness device claude enable` and `codex enable` (stub homes of that user), then uninstall: both engines' settings
     clean; with `--keep-data`, reinstall and `enable` again works.
   - **g. A daemon that cannot come up, installed three ways.** The cause is one the early check passes: a readable
     `cli\data\hook-credential` whose text is `x` (a copy of the good one kept aside, put back after). The task is registered
     first (`harness service status`): a refused task is a sentence and exit 0 by design and would hide the result; when
     it is refused over SSH, run g at the VM's desktop. The branch's own `install.ps1` is served from the VM's 127.0.0.1, its
     manifest through `HARNESS_INSTALL_MANIFEST` (`iex` takes no parameters). Two causes of the end, so six runs:
     the same build again while the daemon already runs in safe mode (service install answers 6), and another build label
     over a healthy daemon whose credential was just overwritten (the restart's `harness start` fails). Each form is run for both causes:
     1. the saved file: `powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1`: the process's exit code is not 0;
     2. `$global:LASTEXITCODE = 0; irm http://127.0.0.1:<port>/install.ps1 | iex; $LASTEXITCODE`: not 0, the window stays open;
     3. the same with `iex 2>&1`: not 0, the window stays open.
     Seen in all six: `✗ Harness started, but it cannot work:` with the reason naming `hook-credential`, then
     `Harness <version> is installed, but it did not start.` with the log and the next step, and neither the closing guide
     nor `Harness could not set itself to start`. Keep each run's whole output for the PR. Credential put back,
     `harness start --restart`: exit 0.
   - Clean-up: uninstall, user, profile and its ProfileList key removed, the VM as it was found. No workflow runs these;
     the install job of `windows-e2e` covers **a** on x64 and arm64 in PR CI. As a proposal, for later pull requests: **g** in
     that install job.
8. **PR CI, by path:** `windows-e2e` x64 and arm64 (`install.ps1`): `installPs1.spec.ts`, `src/lib/uninstall/`,
   `codexPlugin*.spec.ts`, and the install job, whose `harness uninstall --yes` now runs the inline pass and must exit 0.
   That run is where the Windows-only red-then-green of tasks 12-14 is seen green; their red is the as-written cases and
   the seams, on this Mac. `linux-e2e`: `cli.e2e.ts`. The unit suites `ci-plan.py` selects for this diff: `cli`, `pty`,
   `companions`, `desktop`, `mobile`, and `cross-read-scan`. No extra run; a manual one only when the orchestrator hands
   out the turn.
9. **The PR says:** two files the core's process loads change, neither's behavior, and none is added; a Claude Code pane
   that never got a prompt is not here (spec, section 2); `hn.exe` is reported, not here; the red outputs; the numbers of
   6; the six runs of 7 g; platforms (Windows first; macOS and Linux for item 3 and `harness start`). No check needs the
   user.

## Task graph

14 tasks, 8 to 21, all landed.
- Item 1: 8 → 9 → 10; 8 → 10; 8 → 11 → 13; 12 (one file pair with 13); 14 → 15.
- Item 3: {16, 17, 18, 19} → 20 → 21 (21 shares files with 15).

Longest chain: 3 tasks (8 → 9 → 10, 8 → 11 → 13, or 16 → 20 → 21).
