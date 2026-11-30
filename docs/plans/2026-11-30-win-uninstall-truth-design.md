# Windows: uninstall and reinstall tell the truth: design

One pull request, three fixes found by the pty 0.7.3 staging end to end (Windows VM arm64 and Dell x64, 2026-11-30).
Each was checked on `main` at aa9e2aea23. Every behavior change gets a test that fails first, at the layer where the
behavior lives. No new switch or setting.

Goals: a reinstall or a start whose daemon was started and did not come up never exits 0 (a task Windows does not start
over SSH, and a policy that refuses the task, stay a sentence and exit 0: nothing was started); an uninstall that leaves a file never says it is gone; a
Claude Code pane that never got a prompt closes; uninstall takes out the harness-device plugin Harness turned on.

Not here: `hn.exe` after a pty update (reported to the maintainer); Smart App Control; scenarios 4 and 6; the editors'
extensions and Orca's plugin (a proposal, see the end).

## Approaches

- **Item 1, leftover:** (a) look for the cause and fix it there: not found within a bounded search, see below; (b) have
  the last step write its result somewhere a later command reads: the person has left by then; (c, chosen) delete what
  nothing needs before the command exits, so the summary can report it, and leave only `runtime` and `bin` to the last
  step.
- **Item 2:** (a) have the close pass `withoutConversation`: it covers the close alone, and drops an id; (b) keep the
  row unbound until the file exists: undoes PR 4682; (c, chosen) the core's own absent-leaf proof stands in for the
  file's at the stop.
- **Item 3:** (a) edit the engines' files directly: a second way beside `disable`, and it leaves the engine's own
  install records behind; (b, chosen) the code `disable` runs, and direct edits only for Codex's trust tables, which no
  engine command removes.

## 1. Reinstall and uninstall around a file Windows keeps

**What was seen.** After an uninstall, one file stayed `STATUS_DELETE_PENDING` (0xC0000056): `hook-token` on 0.6.87,
`computer-id` on 0.7.3; 1 of 4 cycles and 1 of 3. No process held it; a search-service restart did not free it; a
reboot did once. Its name is still listed, and every open of it fails (Node: EPERM). The next install exits 0, and the
daemon does not run.

**Cause of the file: unknown, and not chased further.** A node script on the VM that publishes a file as
`secureState.ts` does (hard link, then unlink of the temporary) and deletes it left nothing behind in 1250 folders with
five ways to delete it, once each was given 300 ms to settle; without that wait, 3 of 150 folders were not empty for a
moment and then were. So `atomicWriteFile` is not changed. What follows is a bounded retry and an honest message,
whatever the holder.

**Causes of the lie, read in the code and in the E2E logs.**
1. `lib/uninstall/command.ts` prints "Harness is uninstalled." and exits 0 before `cmd.exe` (removal.ts) deletes
   anything, so no leftover can reach the summary.
2. With `computer-id` unreadable, `harness new`, `ps` and the other agent commands die with a stack trace
   (`wantedDaemonIdentity`, four callers in `cli.ts`). These were the traces in the E2E's log.
3. With `computer-id`, `hook-token` or `hook-credential` unreadable, the core's start-up throws, and it stays up in safe
   mode while its master claims the pid file. `waitForMaster` finds a pid and `reportStarted` prints "● started", exit
   0, on every OS. A second `harness start` prints "already running", exit 0.
4. `harness service install` answers exit 5 both for "Task Scheduler did not start it now" (normal over SSH) and for
   "the task ran and the daemon did not come up"; install.ps1's `Register-HarnessService` passes over both.
   `Restart-HarnessDaemon` prints a failed `harness start` and install.ps1 still exits 0.

**Change.**
- **Uninstall (Windows).** The last step is scheduled first, as today. Then, still in the command, every target of the
  plan but `runtime` and `bin` (which this process and `harness.exe` run from) is removed now, a held path tried again
  for about 5 s in all. Neither the marker nor the root goes here: they are the last step's. What is still listed after
  that is named, each file by its own path (at most a few, then a count), as a problem in the summary, exit 1:
  - a delete that Windows accepted and whose name is still listed: Windows is still deleting it; restart this computer
    before installing again;
  - a delete that failed: it could not be removed (its code), and the last step tries again; if it is still there
    afterwards, restart this computer.
  "Still listed" is the folder's own listing, never a failed `lstat` read as gone (`removal.ts` `present`). When the last
  step could not be scheduled, nothing is removed inline, as today. `--keep-data` follows the same rule over its own plan.
- **Removal stays safe.** The inline pass checks the plan and the links as `removeNow` does; a link is removed as a link,
  never followed. Fixed tries, no loop.
- **An unreadable `computer-id` is one sentence** wherever a command dies on it today (the four callers above): the
  file's name, the code and the next step, exit 1, no stack. `harness start` does not read it first: the core reports
  it, so the scheduled task's `--if-down` and a person's start see the same thing in the same place.
- **`harness start` reports what came up (every OS).** Once the pid is found, it reads the master's status file (with no
  master, the safe-mode marker) until it says ready or safe mode, for at most 1 s: a core that fails before it binds says
  so in the same moment as it is claimed. Only safe mode is a failure: exit 1, the reason, the next step and the log.
  Anything else, a core still starting or restarting, is "started", as today, and the owner's rule that a start does not
  hold the window stays: measure a healthy start before and after. A start that finds a daemon running reads once, with
  no wait. `login`, `update` and `service uninstall`, which start the daemon on their way, print the same words and keep
  their own exit codes. The daemon's HTTP answer is not used: in safe mode it cannot be proven this daemon's.
- **The next step in those words.** A reason that names a file that could not be read (EPERM, EACCES, EBUSY) on Windows:
  restart this computer, then `harness start`; if it still cannot be opened, check its permissions (never "delete it":
  `computer-id` is what the backend binds this computer by). Any other reason: the log, and `harness start` once it is
  fixed.
- **`harness service install` (Windows).** "The task ran and the daemon did not come up", and "it came up in safe mode"
  (read for up to 10 s here: nobody's window waits on it), get their own exit code, 6. 5 keeps meaning registered, not
  started now. An install over a daemon that already runs in safe mode is 6 too.
- **install.ps1.** (a) Before it downloads anything, and in every mode but `-App`, it opens `computer-id`, `cli\data\hook-token` and
  `cli\data\hook-credential` for reading, sharing everything, when they are listed; a running daemon's are open to that. One
  that cannot be opened is tried again for a few seconds in all, then fails the install in its usual words ("The step
  that failed: ..."), naming the file and the next step above. It makes no guess at why: without any of these three the
  daemon cannot start. (b) Without `-Desktop`, exit 6 from service install, and a failed `harness start` in
  `Restart-HarnessDaemon`, end the install with exit 1: what was installed, that Harness did not start, the log's path
  and the next step; the closing "installed" text is not printed. A failed `harness start` whose daemon service install
  then brought up (exit 0) is exit 0, and both lines are printed. With `-Desktop` the exit code stays 0 and the line is
  printed: the app starts the daemon itself and shows its state. Exit 5 and a refused task (exit 1: a policy) stay as
  they are.

**Tests, red first.** `uninstall/command.spec.ts` and `removal.spec.ts` (a seam whose file stays listed and answers
EPERM, one nested in `cli\data`: exit 1 and its sentence; a busy one; nothing inline when the last step is refused; links; keep-data);
`removal.real.spec.ts` and the Windows specs for the real unlink; `serviceCommand.spec.ts` (6 against 5);
`installPs1.spec.ts` (a) and (b); the start path's own spec for safe mode, its next step and a slow daemon (what
decides is moved out of `cli.ts` into a `lib/` module so it can be tested without a daemon); an e2e that starts a real
daemon whose `computer-id` cannot be read (a folder at its name stands in on a Mac and Linux) and expects exit 1 with
the sentence, from `harness start` twice (started, then already running).

## 2. A Claude Code pane that never got a prompt is refused at close

**Cause.** Claude Code reports its transcript's path at SessionStart and writes the file at the first prompt. PR 4682
lets the core bind that path while the file is a proven absent leaf of the shape the core derives under its own Claude
roots. `lib/captureResumeIdentity.ts` then demands the file: "the saved conversation file is unavailable", and the stop
is refused (`IDENTITY_UNAVAILABLE`); `stopAgentService` and `sessionCheckpoint.save` demand it again behind it. So
`agent_delete` (Stop Harness and `harness uninstall`), `agent_close` and `agent_purge` all refuse it, and uninstall
exits 1 although its next step ends the pane.

This finishes PR 4682 (released): it taught the bind an unwritten transcript and left the stop demanding the file.

**Why the core.** Only the core stops an agent, and the files that refuse are in its process. No file is added to it.

**Change, the smallest that holds.** For an engine whose unwritten path the core admits (`unwrittenProjectTranscript`,
Claude's layout), a conversation whose bound file is that same proven absent leaf has nothing to resume:
- `captureResumeIdentity` answers the session as it is instead of refusing. The row keeps its id and path, so a file
  that comes back later (a disk that was away) can still be resumed; while there is none, resume says what it says now.
- The proof is the one PR 4682 wrote, with every one of its checks, and the file's name for this session
  (`namedForSession`). Anything else that is missing or unreadable (a root that is away, a link, another owner, another
  shape, another name) stays held. Absent is only a certain "no such file" under a root that is there: the project
  folder real, or itself the proven absent leaf of the real root (Claude Code makes it at the first write). EACCES,
  EPERM, a timeout, a root that is away: held, with a test each.
- Only a person's own request to close or remove takes it: `agent_close`, `agent_delete`, `agent_purge`. Anything that
  stops an agent by itself (the cleanup of hidden harnesses) is held as today; the close an `after_task` timer runs is
  the person's own, deferred, and takes it, with the timer's retries as they are. An absent file never deletes a record on
  its own: `agent_purge` deletes only what the person reviewed and asked for.
- `stopAgentService` holds the proof as it holds a transcript's: read again at each fence up to and including the
  signal to the engine. A file that appears by then (the person sent the first prompt) holds the stop, and the next try
  saves it as any conversation. Once the engine has ended, nothing about the transcript refuses the stop any more: a
  file it wrote as it exited stays on disk under the id and path the record keeps, and a refusal there would leave the
  pane impossible to close.
- `sessionCheckpoint.save` saves the screen alone, as for a Pi chat with no history. An earlier checkpoint of this
  conversation keeps its manifest and history as they are. The close answers `withoutConversation` unless one is kept.
- `agent_purge` of such a pane deletes what there is and no transcript; its review takes the same proof, so a project
  folder Claude Code has not made yet does not refuse it.

A transcript a person deleted while its pane still runs is the same absent leaf, and closes the same way: there is
nothing on disk to keep, the row keeps its id and path, and refusing left the pane impossible to close.

A bound conversation with a turn under way and no file yet is closed only as the mode asks: `idle` and `inspect` still
read the activity as today.

**Tests, red first.** `captureResumeIdentity`, `stopAgentService`, `sessionCheckpoint`, `close` and `purge` specs: the
absent leaf passes; each refused shape stays refused; a file that appears between the capture and the signal holds the
stop, and one that appears after it does not; an earlier checkpoint with a source is kept; win32 names. Claude Code's
own exit is measured once (a throwaway home, the model stub): what it writes on a close with no prompt. An e2e with the fake Claude that writes nothing
before its first prompt: `agent_close` now, `agent_delete` and `agent_purge` succeed and no process is left. Its golden
("capture · claude, unknown": an id with no path) stays held. `test:core` at 100%.

## 3. Uninstall leaves the harness-device plugin on

**Cause.** `harness device claude|codex enable`, and the devices service once a dial has attached, install the plugin
(and write the dial skill). Uninstall removes hooks and rules only, so a plugin whose `harness` command is gone stays on
in Claude Code and Codex.

**Change.** After the daemon has stopped (nothing is left to set it up again) and before the files go, uninstall takes
out, in Claude Code and in Codex:
- **the plugin**, in every home Harness recorded it in (`dial-setup.json`, `dial-skill.json`) and the default homes,
  with the functions `harness device claude|codex disable` is made of: the engine's own `plugin uninstall` / `remove` /
  `disable`, bounded as there. Only Harness's: Harness's record of the set-up says so, whatever the marketplace's source
  (before 638248490b Harness itself added the GitHub one), and without a record the marketplace being Harness's own
  folder does. Anything else is the person's, kept and said; for Codex a home whose marketplace is the person's own is
  never touched, as `disable` leaves it. An engine that is not found is named and the rest goes on; one that refuses or runs
  out its time is a problem line with the command that finishes it. Nothing here can hang the uninstall;
- **Codex's trust records** of the plugin's hooks (`hooks.state` tables keyed `harness-device@openharness:`), edited in
  `config.toml` with the trust write's own reader and replacer: those tables only (they hold two fields, which the hook
  review's remover would keep), a linked config.toml edited at its target with the link kept, a file that changed
  meanwhile read again, at most 3 tries. Only in a home the plugin was taken out of;
- **the `openharness` marketplace entry** when its source is Harness's own folder and no other plugin of it is
  installed, by the engine's own command; otherwise it stays;
- **the dial skill**, only where its text is exactly what this Harness writes; one that differs is left and said.

It does not write `dial-skill.json`'s removal mark: that is the person's word. With `--keep-data`, what was taken out is
dropped from both records (the plugin's versions, the Orca homes, the Codex homes, the skill folders), so a later install
sets it up again; a home or a skill the person had turned off or removed keeps its record. Every step is reported and
none stops the others. The confirmation text says it. Nothing that is absent starts a process.

**Tests, red first.** Specs with fake engine runners and throwaway homes: on, off, absent, the person's own marketplace,
engine missing, engine failing, config.toml changed meanwhile, `--keep-data` then a fresh setup. `command.spec.ts`: the
order, the report, exit codes. `deps.ts` must never reach the developer's real `~/.claude` or `~/.codex` in a test.

## Design check

Nothing new is stored, so growth, read cost and scale are N/A. Concurrency: uninstall edits after the daemon has
stopped; `config.toml` is compared before it is replaced. Compatibility: exit code 6 is read by install.ps1 only,
published with the CLI; an older install.ps1 treats it as any other failure sentence, a newer one with an older CLI sees
5 as today. Rollback: nothing to migrate.

## Verification

- Local gates: `test:core` 100%, `test:harnessd` if touched, `test:portability` if touched; the e2e files named above.
- Windows VM (arm64), a temporary user, the model stub only: install from a branch build, uninstall, reinstall; a
  Claude Code pane with no prompt, then uninstall exit 0; a plugin turned on, then uninstall, settings clean; a held
  file made with a small program that deletes a file another handle has open, for the leftover sentence, install.ps1's
  early refusal and `harness start`'s sentence. The VM goes back clean.
- PR CI: `windows-e2e` by path.

## Left as proposals

- `hn.exe` is not in the updater's `BIN_FILES` (`lib/windows/ptyInstall.ts`), so a pty update leaves the old one until
  install.ps1 runs again.
- The VS Code and Cursor extensions and Orca's plugin, which Harness also sets up, stay after an uninstall.
