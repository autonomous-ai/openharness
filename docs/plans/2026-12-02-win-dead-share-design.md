# Windows: a saved agent's folder on a computer that does not answer never holds the core (2026-12-02)

## Why

On Windows, a saved agent whose working folder is on a network share of a computer that does not answer holds the
daemon core's start for about 44 s. That is longer than the master's heartbeat bound (30 s, `harnessd/supervisor.ts`),
so the master kills the core as hung and starts it again; a few starts like that and the core is in safe mode. One
dead NAS takes Harness down on that computer.

The same stall for a saved row whose transcript was on a dead share was fixed in #4691 (`transcriptSize`,
`core/transcripts/relaunch.ts`). That pull request set the rule kept here: a change of how a folder is checked does not
change what happens for a folder that answers.

## What was measured (Windows 11 ARM64 VM, Node 24, 2026-12-02)

A share at an address nobody answers (`\\192.0.2.x\x\proj`, TEST-NET-1, no machine on any network):

| Call | Time | Result |
|---|---|---|
| `statSync` on a local folder | 0 ms | folder |
| `statSync`, first call on a host | 43,350 ms | `UNKNOWN` |
| `statSync`, the same host again | 3 ms | `UNKNOWN` (Windows remembers the failure for a while) |
| `realpathSync`, new host | 42,999 ms | `UNKNOWN` |
| `existsSync`, new host | 43,488 ms | false |
| `statSync`, a share root `\\host\x` | 43,472 ms | `UNKNOWN` |
| `statSync`, a host name that does not resolve | 5,828 ms | `UNKNOWN` |
| `fs.promises.stat`, 1 or 3 new hosts at once | 43.5-43.6 s each | `UNKNOWN`; the event loop runs, a local stat meanwhile takes 1-5 ms |
| `fs.promises.stat`, 6 new hosts at once | 43.8 s for 4 of them, 85-87 s for the other 2 | a local `stat` on `C:` meanwhile took **43,626 ms** |

So a synchronous call blocks the whole core for 43 s, and an asynchronous one does not block the event loop but holds
one of libuv's 4 pool threads for 43 s: from the fourth dead computer on, every file read of the core (transcripts,
the registry, a stat on `C:`) waits behind them.

A mapped drive letter to a computer that does not answer (`Z:\proj`, the common shape: a NAS mapped as a drive) was
not measured on the VM (a mapping needs the computer to answer when it is made); the plan tries a saved mapping that is
not connected (Verification). It is covered by the same rule either way.

The core start with 0, 1 and 3 such rows and with 50 rows on `C:` is measured in Verification, before and after on the
same VM boot. On this VM the core starts in about 22 s with no rows (the VM runs slowly; the Mac it runs on was at load
10); a run needs the project's own Node (24.22.2 from the runtime manifest): with 24.3.0 the core waits forever at its
named pipe.

## Where the core touches a saved row's working folder (read in the code)

1. **Start, restore** (`core/agents/restoreLaunch.ts` → `lib/workspaceCheck.ts` `workspaceMissing`): one `statSync` per
   row whose pane is rebuilt, one row after another, inside the boot pass the start waits for before `[cli] ready`
   (`core/main.ts`, `heldLaunches.boot` → `restoreAgents({ defer: true })`). This is the 44 s.
2. **Start, cwd repair** (`lib/cwdRepair.ts` → `engines/kit/projectFolder.ts` `projectMatches`): `realpathSync(cwd)`
   for a Claude row whose folder name does not match its transcript's project folder by name.
3. **Requests on a saved or running agent**: resume (`lib/resumeAgentService.ts`), restart
   (`core/agents/restart.ts`), retarget (`core/agents/retarget.ts`), external preflight
   (`core/agents/externalPreflight.ts`), all through `workspaceMissing`; fork (`core/agents/fork.ts`, `statSync`);
   create (`core/agents/create.ts`, `statSync` and `realpathSync` of the folder asked for, and `isFolder` of an
   OpenClaw local folder).
4. **Every list a device asks for** (`core/wifiAgents.ts` `storeAgents`, through `wifiView` and the Store's
   "folder in use" check): `realpathSync(cwd)` of every live row, each time.
5. **Discovery adopting a running engine** (`core/agents/adopt.ts`): `existsSync(found.cwd)` of a process found running.
6. **The worktree guard** (`lib/purgeAgentService.ts` `blocksFolder`): `realpathSync(cwd)` on resume, create, external
   preflight and terminal open (`core/terminals/open.ts`), before any other check, even when no worktree job runs.
7. **A harness's runtime** (`dsh/runtime.ts` `forkRuntimeKey`, `prepareHarnessLaunch`): `existsSync` and folder writes
   under the workspace, on fork and on a harness's launch; on Windows the services run in the core's process.
8. **The workspaces, in the core's process on Windows** (`services/workspaceFrames.ts`, `services/workspaces.ts`):
   every agent's Git facts for its frame (`lib/agentProject.ts`: a `stat`, `realpath`s and Git), the folders its work
   named (`lib/sessionGitContext.ts`) and its branch's name (`lib/branchNaming.ts`), four agents at once, from the
   service's start, beside the start's look, and again every 15 s. Missed at first: with three rows on such
   computers, these reads and the look held five pool threads, and the registry's writes timed out (VM, 2026-12-02).
9. **The other readers in the core's process on Windows**, found after 8, each on an agent's folder or its
   repository's git folder: the viewers (`services/viewers.ts`); Claude Code's settings and lists
   (`engines/claude/runtimeProfile.ts`, `engines/claude/lists.ts`); the branch badge (`lib/gitPullRequest.ts`); the
   projects service: `scm_project_info` (`scm/scmProjects.ts`, `scm/gitScmProject.ts`, `lib/gitProject.ts`), the
   preview (`lib/projectPreview.ts`), the folder picker (`lib/fsBrowse.ts`), media (`lib/mediaPreview.ts`) and the
   path fence (`lib/pathContainment.ts`); a worktree deletion's preview and review (`lib/worktreeDeletion.ts`); a shell
   opened in a folder (`services/shell.ts`); Harness Monitor's storage measure (`lib/harnessTelemetry.ts`); a session's
   migrate (`services/sessionMigrate.ts`); Change agent, with the folders its repository's `.git` names and a fork
   parent's folder (`lib/agentHandoff.ts`, `lib/handoffGit.ts`); the orchestrator's start, tasks and artifacts
   (`orchestrator/service.ts`, `orchestrator/artifacts.ts`); the registry's hook bind (`lib/registry.ts`), with the real
  path of a hook's folder that drifted from its transcript's project folder.

After a check says the folder is there, the launch enters it in the pane's shell, in the pty host's process, not the
core's. The transcript reads were made safe by #4691.

## Goals

- The core's start never waits on a folder that does not answer longer than one short bound, whatever the number of
  such rows or computers.
- No call of the core on a folder that does not answer blocks its event loop, and such calls never take more than two
  of libuv's four pool threads, so the rest of the core's file work goes on.
- A folder that answers behaves exactly as today: the same check, the same result, the same launch, on every platform.
- The row says what is wrong in words a person understands, and the agent starts by itself once its computer answers.
- A request (resume, restart, retarget, fork, create) on a folder that does not answer is refused within the bound,
  with a named reason, instead of holding the core.

## Non-goals

- Making a dead computer answer, or reconnecting a drive.
- macOS and Linux behavior: the same results as today for every folder (a dead NFS mount there is out of scope; the
  code path stays the one it is, only awaited).
- The pane's own shell entering the folder after the check (pty host process, not the core).
- Transcripts (#4691 has them).
- Any client change: the words travel in fields every client already shows.

## Anti-goals

- A folder that answers, on any platform, launched later, refused or shown differently than today.
- A setting or switch for the bound.
- A path or host name in a log line or an error (data, never in logs: AGENTS.md rule 7).

## Approaches considered

- **A. Hold every row on a `\\host\share` path at start without touching it, check after ready.** One rule for UNC
  paths only. Leaves a drive letter mapped to a NAS (`Z:`) out, and a second rule would be needed for it.
- **B. One bounded folder check for every path, grouped by its root (chosen by the orchestrator).** No guess about
  which path is on the network: on Windows each path's root is its drive letter or its `\\host\share`, and the check
  limits how long a caller waits, how many calls run on one root and how many roots that have not yet answered are
  asked at once. A local root answers in under a millisecond, so nothing changes for it. Covers `Z:` and `\\host\share`
  alike, with one way.
- **C. A synchronous stat in a worker thread with a timeout.** Does not use the pool, but adds a thread per call and
  more code; the pool limit in B gives the same protection.

## The design

### The folder check (one module, `lib/folderCheck.ts`, used by every place above)

`checkFolder(path): Promise<'folder' | 'missing' | 'not-answering'>`

- `folder`: the path is a directory (today: `statSync(path).isDirectory()`).
- `missing`: it answered, and it is not a directory or not there, or the call failed with an error that is not a
  network one (today every error is "missing": kept for those).
- `not-answering`: no answer within the bound, its root is known not to answer (below), or, on Windows, the call
  failed with a network error (`UNKNOWN`, `ETIMEDOUT`, `EHOSTUNREACH`, `ENETUNREACH`, `ECONNREFUSED`, `ECONNRESET`),
  however fast, on a `\\host\share` root or on a root whose call passed the bound before: Windows answers the second
  call on a dead computer in 3 ms with `UNKNOWN`, from its own memory of the failure, and that is still a computer that
  does not answer. On any other root (a local drive) such an error is `missing`, as today (a test holds this). A share
  that is gone on a computer that answers gives the same network code (VM, 2026-12-02), so it too is `not-answering`;
  the words say the network folder is unavailable, true either way. Stated limit: a mapped drive whose computer does not answer, asked after a core restart while Windows
  still remembers the failure, gets a fast network error on a root this core never saw pass its bound, so it answers
  `missing`, as today.

The cwd repair alone asks `checkGone(path)`, which tells `gone` (a stat that failed with `ENOENT`, the one proof a
folder is not there) apart from `missing`; every other caller gets `missing` for it.

On Windows:

- **Root.** `\\host\share` (also through `\\?\UNC\host\share`), compared without case; or the drive letter (`z:`).
  Anything else (a device path, which #4691 refuses as a transcript) is its own root.
- **Bound.** A caller waits at most 2 s for its answer. The call itself goes on in the background until Windows ends
  it, and its answer updates what is known about the root. A root is judged on the call's own 2 s, counted from its
  stat's start: a call that began late in its caller's bound (after a slot, or behind another call) and answers within
  its own 2 s is a root that answers. A bound that ends while the event loop was held (the start's synchronous work)
  lets the I/O that finished meanwhile through first: its timer ends only after the next poll, so a stat on `C:` that
  answered in time is not read as a miss (on the VM such folders were held before this).
- **One call per root.** While a call on a root is pending, another check on the same root waits for that call (within
  its own bound) and is answered from it: an answer of any kind means the root answers, and its own stat is then made.
- **At most two roots not known to answer.** A root is known to answer once a call on it settled within the bound
  with an answer that is not a network error. The drive of the core's own data folder and the system drive
  (taken from the file system, not `%SystemDrive%`) are known to answer from the start: the core has just read its
  registry there. On those drives the memory is per folder, not per root: one folder under `C:` that is a link to a
  share whose computer does not answer quiets that folder, not the drive. Their calls take no slot until a call on one
  of the drive's folders passes its bound; from then on each call there takes a slot, as on a root not known to
  answer, until one on that drive answers within its bound, so links under `C:` to such computers hold no more than
  the two pool threads. At most 2 calls on roots not known to answer
  are pending at once; a third such check waits for a slot within its bound, and gets `not-answering` when none frees.
  A call that missed its bound holds a slot until it settles, on any root, as it holds a pool thread until Windows
  ends it. So at most 2 pool threads are held by computers that do not answer, but for one stated limit: several
  shares that had answered and stop at once each make a call with no slot, so for their first 2 s they can hold more
  than two.
  Known limit, from that rule: while two computers that do not answer are being asked (each for up to about 43 s, at
  most once per memory period), a third root never asked before (a second local disk, say) is not asked, and its check
  says `not-answering`; a held row on it starts at the next pass after a slot frees.
- **Not answering, remembered.** A root whose call passed the bound (or failed with a network error, above) is not
  answering for a while from that moment: 1 minute the first time, doubling each time it is asked again and still does
  not answer, at most 15 minutes. A miss counts once per call: the checks that waited on the same call do not double
  the period again. A check in that time answers `not-answering` at once, with no call, but for a
  person's request (Requests, below). A call that settles with an answer that is not a network error clears it (the
  computer answered, slowly), and the next time starts at 1 minute again. The root is logged as answering again only
  when a call answers within its bound: one that answers only past it misses again at its next call.
- **Real path.** A folder's real path (for the lists, below) is its root's one call, as a stat is: started right after
  its folder answered `folder` within its bound, bounded at 2 s, and in the slots as a stat (on a root not known to
  answer it takes a slot; on one that answers, only once it misses its own bound). It does not wait for a slot: when
  none is free it is not taken, and a later `folder` answer tries again. It answers no check, so a check waiting behind
  it makes its own stat. A miss is remembered as a stat's miss.

On macOS and Linux the check is the same stat as today, awaited, with no bound and no grouping: the result is the
same for every folder. (A test holds this.)

### Start

- Before the restore pass, the start checks each distinct root of the saved rows at once (one call per root, the two
  slot limit above), so the start waits at most one bound in all, not one per row. A root with no answer in that
  check (past the bound, or no slot) is `not-answering` for the whole restore pass, so no row waits again. While the
  look runs, a check begun beside it (the cwd repair's) waits for a slot as any. From when the look ends until the
  boot's restore ends (`endWarm`), a check that finds no slot, or on a root the look never saw and not a known drive,
  answers `not-answering` at once, with no call and nothing remembered, rather than wait a bound per row.
- Restore asks `checkFolder` for each row it rebuilds (instead of `workspaceMissing`):
  - `folder`: launched as today.
  - `missing`: today's `CWD_NOT_FOUND`, today's words.
  - `not-answering`: **held**, in its waiting pane, as a launch held for a service is today (`lib/restoreAgents.ts`
    `held`, `core/agents/heldLaunches.ts`), with the service `folder` and the words:
    `The network folder this agent works in is unavailable. It starts by itself when the folder is back.`
    ("The network folder", not its computer: a share that is gone on a computer that answers gives the same network
    code, and the words are true either way.)
    The held passes after ready check it again (no sooner than the memory above lets a new call go: 1 minute, growing
    to 15) and launch it the moment its root answers; `missing` then fails it as today. It stays held until its
    computer answers or the person closes it: it is never failed for waiting. However many rows wait, the passes come
    on the held passes' one timer (2 s, doubling to 30 s), and each tries every held row: the rows its four flights
    turn away start as flights end. (Tried again every 500 ms, eight such rows ran a pass every 500 ms for good: VM,
    2026-12-02.) A pass waits for the rows it turned away before it writes its line, so the line counts every row's
    outcome. A row held again for the same reason is not rewritten in the registry and not logged again.
- cwd repair: only `ENOENT` changes a cwd. A drifted row is moved to its transcript's folder only when its folder
  answers `folder` (and does not resolve to the transcript's) or `gone`; any other error (`UNKNOWN` on a local drive,
  `EACCES`, `EPERM`), a file, or `not-answering` never moves it or its forks, and it is left for a later start. A
  transcript-less fork follows its source's move only when its own folder answers `folder` or `gone`. Its
  `realpathSync` runs only after a `folder` answer.
- A held row a person restarts goes through the held restart path as today (`heldLaunches.ts` `restartHeld`): its
  folder is asked with a fresh call first (Requests, below), a held pass's launch of it already running is let end,
  and if its computer still does not answer the restart is answered `SERVICE_UNAVAILABLE` with the held words by that
  call, with no restore.

### Requests

Resume, restart, retarget, external preflight, fork, create and terminal open ask `checkFolder` before any other call
on the folder (the worktree guard included), and a harness's runtime paths after it:

- `folder`: on as today (the synchronous calls after it run on a root that just answered).
- `missing`: today's `CWD_NOT_FOUND`.
- `not-answering`: refused before anything is stopped or started, with `CWD_NOT_FOUND` and the detail
  `The network folder this agent works in is unavailable. Try again when it is back.` (Clients already show this code;
  no client change.)

Change agent asks its folder, then the folders its repository's `.git` names and, for a fork, its parent's folder,
before any synchronous call on them, each with a fresh call; one that does not answer refuses it with Change agent's
own codes (`NO_PROJECT` for its folder, `HANDOFF_UNAVAILABLE` for its repository's, `IDENTITY_UNAVAILABLE` for a fork
parent's).

Every person's request asks fresh (`again(path)`, `checkFolderAgain`): a call bounded at 2 s, one per root, within the
two slots, never answered from the 1-15 minute memory or the start's look, as its computer may answer again within
them. An adoption's request and the external-resume pass it starts ask fresh too. The held passes and the
external-resume retry loop, which ask every few seconds, answer from memory (`checkFolder`).

### Lists and discovery

- `storeAgents` on Windows: a row's canonical path is the one the check took in the background (an asynchronous
  `realpath`, off the core's loop, its root's one call, bounded and in the slots as above) after its folder answered
  `folder` within its bound, kept in memory by the check; a row never checked, or whose real path is still being taken, is given as saved. No call on a folder is
  made from a list, so a computer that stops answering after start never holds a list. After ready, on Windows, one
  background pass checks each row's folder not kept yet, one at a time within the bound and slots
  (`core/wifiAgents.ts` `checkListedFolders`), so a pane that outlived the core and a discovered agent get their real
  path too. Stated limit: until that pass reaches a row, and for a row whose computer does not answer, the Store's
  `WORKSPACE_IN_USE` guard compares the saved path. On macOS and Linux the list takes `realpathSync` as today.
- The worktree guard (`blocksFolder`) answers "not blocked" without touching the folder when no worktree job runs (its
  answer today in that case), and asks `checkFolder` first when one does.
- Discovery's adoption asks `checkFolder` instead of `existsSync`.
- The registry's hook bind (`lib/registry.ts`): when a hook's cwd, or the row's saved one, drifted from its
  transcript's project folder by name, the bind never waits on a folder: only a folder whose `folder` answer is
  already in the check's memory is compared by its real path, as today. Any other (its root not yet heard from, or not
  answering) is compared as saved at once, and its check runs in the background; its answer is used from the next bind
  on. The start and a person's requests keep their 2 s bound.
- The workspaces' reads (8) ask `checkFolder` before any call on the folder: one that does not answer is what was
  read there last, or a folder with no Git facts, and its branch keeps its name, named at a later pass. The other
  readers (9) ask before any call on the folder or the repository's git folder too: `checkFolder` for a background
  or periodic read, `checkFolderAgain` or `folderNotAnswering` for a person's request. Off Windows the check is a
  `stat`, and every answer is as today.
- `folderReads.spec.ts` lists, for each file that asks the check (`lib/registry.ts` among them), the synchronous fs and child_process calls left in
  it with why each may run, and fails on a new one.

### What is seen and logged

- The row: launch `held`, service `folder`, the words above (desktop, mobile and the pane already show a held launch's
  detail).
- Log, no path or host: one line per root when it stops answering and when it answers again
  (`[folders] a folder root does not answer`, `[folders] a folder root answers again`), and the restore's
  existing `held · waiting for folder` line per row.
- A measure for the start: how many rows were held for `folder` at start (a count, no content), on the held pass's
  line, which counts the rows' state after the pass and is said only when it changes.

## Known limits

- The scope is the places found (1-9). Others may remain: `folderReads.spec.ts` sees synchronous calls only, so an
  asynchronous call made without asking the check first is not caught.
- On stop, the master may kill the core after the registry is saved while a pool thread is still inside a stat of a
  share that does not answer: Node's exit waits for that thread.
- A healthy folder that shares a root with a dead one (a junction under `D:`, a DFS namespace root) is held while the
  dead call on that root is pending.
- After a miss on a known drive while both slots are held, a healthy folder on that drive answers `not-answering`
  until a slot frees.
- Links on a known drive asked at the same moment, before any of them missed its bound, can each hold a pool thread.
- A mapped drive asked after a core restart answers `missing`, as today (the check, above).
- A folder's real path is taken once while its folder answers: a link changed meanwhile keeps the real path first
  taken.
- A Change agent refused for a folder that does not answer shows the client's own text for `HANDOFF_UNAVAILABLE`,
  not the folder words.
- Other checks on a share wait behind its real-path call: a few round trips on a healthy share.

## Constraints

- The core stays small: the folder check is a session concern (a saved session's folder), about 350 lines in the
  core's own `lib/`, listed in `architecture.coreFiles.txt`; no new process, no new dependency.
- No fixed sleeps in tests; time and the stat are given to the module so a test drives them.
- The unit tests fake the cause on a Mac: a stat that never settles, one that settles after the bound, one per root.
- Windows is checked end to end on the VM, red on the base and green on the branch.

## Verification (red on the base, green on the branch; Windows VM, the same boot, base and branch alternating)

- **Red on the base:** with 1 row whose folder's computer does not answer, the core is killed by its master (`hung` or
  `did-not-bind`) or is not ready within 60 s; with 3 rows on 3 such computers, the same, and safe mode is reached or
  the core keeps restarting.
- **Green on the branch:** with 0, 1 and 3 such rows: ready, no core restart, health 200 throughout, the start at most
  2.5 s longer than with 0 rows (one bound plus slack); the rows show the held words. A computer that answers again
  is the unit tests' part (making one go away and come back on the VM needs the firewall, which is not touched).
- **Healthy rows:** 50 rows on `C:`, start time median of 5 runs each, base and branch alternating: the branch's median
  within 5 % or 1 s of the base's, whichever is larger (the VM's own spread is several seconds).
- **The pool:** a `stat` on `C:` while 1, 4 and 8 such computers are being asked by the core (rows on them): under
  100 ms on the branch; on the base, measured as it is (43 s from the fourth).
- **A mapped drive:** a row on a mapped drive letter whose computer does not answer, the mapping saved but not
  connected: measured if Windows tries to connect it on the first touch; otherwise
  noted "read in the code, not measured".
- **Mac:** the e2e restore and resume suites as they are, and the unit tests below; numbers of a 50-row start on the
  Mac before and after.

## Left to the builder

- The exact names (`checkFolder`, `folderRoot`, the service name `folder`) and where the pre-start root check is wired.
- How the pre-start check passes its results to restore (a warmed memory in the module is fine).
- How `storeAgents` reads the module's memory.

## Calls made in this design (the orchestrator may reverse any)

- A Windows network error means `not-answering` however fast it comes.
- The core's data drive and the system drive are known to answer from the start.
- A held-for-folder row restarted by a person goes through the held restart path, as any held row does.
- Windows lists keep the canonical path from the folder's last answer; macOS and Linux unchanged.
- The worktree guard does not touch the folder when no worktree job runs.

## Questions settled by the orchestrator

- Approach B, mapped drive letters in scope (2026-12-02).
- A request refused on a folder that does not answer uses the existing `CWD_NOT_FOUND` (clients unchanged); the exact
  words are on the held row.
- A row held for its folder stays held for ever, asked again every 1 minute growing to 15; the person can close it.
- A test holds that `UNKNOWN` on a local root is `missing`, as today.
- Before ready only bounded calls: ≤ 2 s wait, ≤ 1 call per root, ≤ 2 slow roots at once; then held with the words
  above.
- 50 rows on `C:` must not start measurably slower (numbers before and after).
- macOS and Linux: the same results, with a test.
- The start's count of rows held for a folder is a count on the held pass's existing log line.
- `[folders] a folder root does not answer` carries no row count.
- A person's restart of a row held for its folder makes a fresh call bounded at 2 s, never answered from the 1-15 minute
  memory, still one pending call per root and two slots.
- The cwd repair moves a drifted row to its transcript's folder as today only when its check answers `missing`; on
  `not-answering` it never rewrites its cwd and never moves it (narrowed after review: `ENOENT` only, below).
- Adoption on a folder whose computer does not answer: `CWD_NOT_FOUND`, "The network folder this agent works in is
  unavailable. Try again when it is back."
- After the VM run: the words name the network folder, not its computer. A network error on a share is held as not
  answering also when its computer answers and only the share is gone, and the words are true either way.
- After review: every person's request (resume, restart, retarget, fork, create, terminal open, adoption) asks with a
  fresh bounded call; held passes and the external-resume retry loop answer from memory.
- After review: only `ENOENT` changes a cwd in the repair; any other error, a file or `not-answering` never moves a row
  or its forks.
- After review: on Windows, after ready, one background pass checks each row's folder once so the Store's list keeps its
  real path; until then the `WORKSPACE_IN_USE` guard uses the saved path, a stated limit.
- Later: the words are "The network folder this agent works in is unavailable. It starts by itself when the folder is
  back." on a held row and "... Try again when it is back." on a refused request.
- Later: the scope stops at the places found (1-9); moving the services out of the core's process on Windows is a
  separate proposal.
- Later: the stop limit (Known limits) is accepted.
- Later: the VM's CPU target for held rows is ≤ 0.5 % of one core above the 0-row run, on the same VM boot, base and
  branch alternating.
