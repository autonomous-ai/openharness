# Windows rules

Everything here cost real time on a real Windows computer. Read it before you change code that starts a
process, runs a script, or shows text on Windows, and before you test anything there. A person on Windows
must see what a person on a Mac sees: the app, and nothing else.

## In short

The rules AGENTS.md carried until 2026-11-11; the sections below have the details.

Every feature looks and works on Windows as on a Mac. Read these rules before changing code that starts a process or
testing on Windows.

- Never open a window the person did not ask for, not even for a moment, in the product or in tests: `detached: true`
  flashes consoles and `windowsHide` does not fix it. Use `ownProcessGroup()` in the CLI and `startHidden`/`runHidden`
  in Desktop.
- Prove it by recording the windows in the person's session on the signed build; SSH cannot see windows.
- On a Windows problem, read how the Mac path solves it and do the same the Windows way. A new Windows mistake goes
  into the rules with a test.

## 1. Harness never opens a window the person did not ask for

On a Mac a background program has no window. On Windows a console program started by a process that has no
console gets a new console, and that window flashes up and closes. The person sees it every time, and they
cannot tell what it was.

Measured on Windows 11 with Windows Terminal as the default terminal (2026-11-05). A Node parent with a hidden
console, as the daemon has, starts `cmd`, and `cmd` starts `ping` and `powershell`:

| Node `spawn` options | A window flashes? |
|---|---|
| `detached: true` | **Yes** |
| `detached: true, windowsHide: true` | **Yes** |
| none | No |
| `windowsHide: true` | No |

Why: libuv turns `detached` into `DETACHED_PROCESS`, so the child has no console at all, and each console
program it starts then gets a new one. `CREATE_NO_WINDOW` is ignored beside `DETACHED_PROCESS`, so
`windowsHide` cannot rescue it. It looks hidden in a quick test when the child itself starts nothing.

The rules:

- **CLI (Node): never `detached: true` on Windows for a program that starts other programs.** Use
  `ownProcessGroup()` from `cli/src/lib/windows/noWindow.ts`: its own process group on macOS and Linux, a hidden
  console on Windows. `cli/src/lib/windows/noWindow.spec.ts` fails on a new `detached: true` anywhere in `cli/src`
  unless that file lists it with the reason.
- **A process that must outlive Node** (Node ends a child that is not detached when Node exits) starts through
  `bin\harness-launch.exe` (`cli/src/lib/windows/launcher.ts`), which uses `CREATE_NO_WINDOW`, or through a small
  detached runner that starts the real work hidden (`cli/src/engines/kit/windowsInstall.ts`,
  `cli/src/lib/engineProcess.ts`).
  An engine process that may hold the login starts in `cli/src/lib/engineProcess.ts`, its stdio passed straight through
  and nothing ending it. Start a new one there. Still elsewhere, besides agents' panes: on Windows the one-shots
  of Claude Code and Codex, which no signal ends and which go with their service (Node's job), sign-in (tied; a Claude
  Code's that is under 60 s old or being taken is not ended by another) and the other engines' commands.
- **Desktop (Dart): use `startHidden` and `runHidden`** (`desktop/lib/core/hidden_process.dart`). Plain
  `Process.start` and `Process.run` in normal mode are hidden too. `ProcessStartMode.detached` is only for a GUI
  program (`explorer.exe`, the launcher). `inheritStdio` and `runInShell` are not for a console program.
- **Rust:** `CREATE_NO_WINDOW`, never with `DETACHED_PROCESS` (`pty/src/launcher.rs`).
- **A scheduled task** runs a GUI-subsystem program (`harness-launch.exe`), never `powershell.exe` or `cmd.exe` in
  the person's session. `powershell -WindowStyle Hidden` still flashes before it hides.
- **Test helpers follow the same rule.** A script that runs on someone's computer through a scheduled task must run
  hidden (WScript `Run line, 0, True`). A window from a test looks exactly like a window from the product.

Prove it by recording, not by watching: list the visible windows of class `ConsoleWindowClass`,
`CASCADIA_HOSTING_WINDOW_CLASS` and `PseudoConsoleWindow` every 40 ms through the flow you changed, with each owner's
command line. A person's eye misses most of them, and a run over SSH sees none, because SSH lands in session 0.

Sources: [Node `child_process`](https://nodejs.org/api/child_process.html) (`windowsHide` defaults to `false`
everywhere), [Process Creation Flags](https://learn.microsoft.com/en-us/windows/win32/procthread/process-creation-flags),
[Creation of a Console](https://learn.microsoft.com/en-us/windows/console/creation-of-a-console), Dart SDK
[`process_win.cc`](https://github.com/dart-lang/sdk/blob/main/runtime/bin/process_win.cc).

## 2. Starting processes

- A **detached PowerShell has no console, exits 0, and runs nothing.** A zero exit from it proves nothing: check the
  result the script should have made.
- Node ends a child that is not detached when Node exits (a kill-on-close job). Only that direct child: what the child
  starts in turn is outside the job.
- **A child gets every inheritable handle of its parent, the parent's own standard handles too**, beside its stdio, and
  passes them on: whoever reads the parent's output then waits for what the child leaves running. Rust's `Command` does
  not clear them (`keep_standard_handles_from_node`, `pty/src/command.rs`). Test: `pty/tests/harness_command.rs`.
- SSH sessions and scheduled tasks end their children too. A survival test run through either one tells you nothing about
  a person's computer. Test from the app.
- `-EncodedCommand` makes PowerShell write CLIXML to stderr. Use `-Command` when anyone reads the error.
  Inside `-Command`, `-ErrorAction Stop` needs `try`/`catch` for the script to end.
- **Windows' own programs run by their full paths.** Node on Windows looks for a bare name in the folder it runs in
  before PATH. `powershellPath()` and `systemProgram()` (`cli/src/lib/windows/powershell.ts`) name System32's, and
  `windowsFolder()` and `windowsSystemProgram()` in Desktop (`desktop/lib/core/windows_folder.dart`). Windows' folder
  is asked of the file system (`systemRoot()`, `windowsFolder()`), never read from `SystemRoot`, `windir` or `ComSpec`:
  whoever starts the process sets those, and they can name another folder. Tests:
  `cli/src/lib/windows/systemProgram.spec.ts`, `desktop/test/windows_folder_test.dart`.
- **git, gh and any program run in a project's folder run by an absolute path, found once.** Node and Dart on Windows
  run a `git.exe` in the child's working folder before PATH, so a `git.exe` committed to a repository would run as
  `git` there, and adding a folder to PATH cannot stop it. Take PATH's drive folders only (`pathEntries`), the `.exe` alone
  (a `.cmd` needs `cmd.exe`), then the installers' folders: `gitPath()` and `ghPath()` (`cli/src/lib/gitOnPath.ts`),
  `ProgramPath` in Desktop, for git, ssh and winget (`desktop/lib/core/program_path.dart`). Never Scoop's machine-wide
  root (`SCOOP_GLOBAL`, `%ProgramData%\scoop`): any user can write there. Tests: `cli/src/lib/gitOnPath.spec.ts`,
  `desktop/test/program_path_test.dart`.
- **A link opens with no shell.** `cmd.exe /c start` ends the command at a URL's `&` and runs the rest, splits it at a
  space and expands its `%`, and a sign-in URL is full of `&`. Open it through System32's
  `rundll32.exe url.dll,FileProtocolHandler <url>` (`browserCommand` in `cli/src/lib/openInBrowser.ts`), and refuse a
  URL holding whitespace or a quote: Node quotes an argument holding a space, a tab or a double quote. Test:
  `cli/src/lib/openInBrowser.spec.ts`.

- **A paste can arrive as keys.** The Mac gets one paste event, so Enter after it is safe. Codex on Windows gets a stream of key
  presses, and an Enter within 120 ms of the last becomes a newline in the paste (codex-rs `paste_burst.rs`): the message stays in
  the composer and every later one waits behind that "draft". Wait for the paste to show on screen (`lib/pasteOnScreen.ts`), not a
  fixed time.

- **An unsigned program is blocked, and the person is told.** Smart App Control refuses it (`spawn UNKNOWN`, thrown by `spawn`, not
  an `error` event), and each attempt can raise a notice naming Node.js. Never poll an unsigned program: run what it starts, if that
  is signed (`gridCommand` in `lib/gridBinary.ts`), or stop asking. Check `Microsoft-Windows-CodeIntegrity/Operational` after a change.
  Measured again 2026-11-09: Hermes' `hermes.exe` is an unsigned uv launcher (its bundled Python is unsigned too), so a
  Hermes harness on that PC never started. Only the launcher is refused — the Python it names runs the package fine — so
  `windowsEngineArgv` steps past it the same way (`lib/windows/hermesLaunch.ts`).

- **What Harness runs in place of an engine must still read as that engine.** After the step above, the pane's Hermes was
  `python.exe -I <root>\bin\hermes-boot.py`, which the process rules did not know: every Hermes pane after the first was
  never confirmed and showed "Waiting to confirm the native engine process" after 10 minutes (DESKTOP-0TFH0OJ, 2026-11-09).
  The boot module is owned by file identity (`hermesBootFileKey`, `lib/engineBin.ts`). Hermes' gateway, a child of the first
  client here, is never an engine (`hermesGatewayProcess`), and since it runs every session's hooks with its own
  environment, a hook is placed by the pane its session was opened from (`HERMES_SESSION_PANE`), not by its own.
  Tests: `lib/processTable.hermesGateway.spec.ts`, `hookServer.spec.ts`.

- **A pane's job allows explicit breakaway, so an engine can start a helper of its own.** Without
  `JOB_OBJECT_LIMIT_BREAKAWAY_OK` Windows refuses `CREATE_BREAKAWAY_FROM_JOB` with `ERROR_ACCESS_DENIED`: Hermes' gateway
  daemon is started that way, so every Hermes pane exited 2 with `Gateway inaccessible: windows_breakaway_unavailable`
  on DESKTOP-0TFH0OJ (2026-11-09). A Cygwin/MSYS root (Git Bash) is the exception and gets no flag: Cygwin reads it and
  then passes breakaway to every child it starts (`setup_user_rlimits`), which would take an ordinary `npm run dev` out
  of the pane's job (`job::breakaway_allowed`). A program that breaks away on purpose is no longer listed by `jobPids`
  and is not ended with the pane — that is what asking to outlive it means.
- **A program found by an engine's name may be another app.** A Microsoft Store app's alias in `WindowsApps` (older
  Claude desktop apps registered `claude.exe`) cannot be stat'ed or run by Node (`EACCES`): it is no engine, and with
  nothing else found the engine is installed (`storeAppAlias` in `cli/src/engines/kit/launchExecutable.ts`). The Claude
  desktop app's own `Claude.exe` answers `--help` by opening its window and never exiting, so a `claude` on Windows is
  asked `--version` first and refused unless it says Claude Code (`notClaudeCode` in `cli/src/engines/nativeLaunch.ts`).
  A customer's launches held at "permission flags" for good (2026-11-10).
- **An app's own `.cmd` may forward to an `.exe`, not start Electron.** VS Code's `code.cmd` and Cursor's `cursor.cmd`
  set `ELECTRON_RUN_AS_NODE=1` and run the app's `.exe` on a CLI script. Orca's `orca.cmd` (1.4.263) checks its first
  arguments and runs `orca.exe` beside it, and Orca's own comment there says `cmd.exe` reparses a message body (read on
  a Windows 11 ARM64 VM, 2026-11-20). Read what a launcher does before you run it: Orca's is run as its `orca.exe`, and
  a `.cmd` of any other shape is refused, never run through `cmd.exe` (`cli/src/lib/windows/program.ts`). Test:
  `cli/src/lib/windows/program.spec.ts`, against the launchers as installed (`cli/src/lib/windows/fixtures/`).
- **An engine is started by the program its lookup finds, never by its bare name.** `spawn` with no shell finds neither
  an npm `.cmd` nor a `claude.exe` off PATH: every one-shot worker failed with ENOENT, and the voice router never had a
  warm one. Find the engine as the daemon does (`engineNearby`, `cli/src/lib/engineBin.ts`), then start what it found
  through `windowsProgram` (`oneShotProgram`, `cli/src/lib/oneshot.ts`). Tests: `cli/src/lib/engineBin.nearby.spec.ts`,
  `cli/src/lib/oneshot.program.spec.ts`.
- **A launcher's paths change with each update.** VS Code's script sits in a folder named by its build's commit
  (`8a14f0cc1b\resources\app\out\cli.js` in 1.147.0), so a path read once is wrong after the next update. Read the
  launcher at every start. Test: `program.spec.ts`, "reads the launcher at every start".
- **Windows PowerShell takes seconds to start.** 3-6 s inside Claude Code, 1.3-1.8 s for one `Get-AppxPackage` ask
  (VM, 2026-11-20). Run synchronously in the VS Code gate's process, it held the devices' listener there past the
  extension's 2 s for a stream's head, and the extension opened its stream again. Never run PowerShell synchronously in
  a process that serves anything: ask in the background, bounded in time, and answer with what is known meanwhile (the
  `codex` on PATH until the ChatGPT app's folder is known, `cli/src/cable/hosts/codexQueue.ts`). Tests:
  `cli/src/lib/windows/storePackage.spec.ts` (the 10 s bound), `cli/src/cable/hosts/codexQueue.spec.ts`.
- **A PowerShell script imports each module it calls by path, with autoload off.** Autoload finds a command by
  searching every module on `PSModulePath`: the first command it had to find cost a Windows PowerShell 5.1 process
  22-29 s on windows-11-arm and 0.25-0.8 s on windows-latest (runs 43581413308, 43582091190), and the peer query
  (`cli/src/lib/peerAccount.ts`) timed out at 93.7 s against its 45 s bound. `ptySignatures.ts`, importing by path, took
  1.8 s on the same runner. A script starts with `modulesByPath(...)` (`cli/src/lib/windows/powershell.ts`):
  `$PSModuleAutoLoadingPreference = 'None'`, then each module by its folder in `$PSHOME\Modules`, as a string, since
  `Join-Path` is itself a module's command and LocalAccounts keeps its manifest in a version folder (`1.0.0.0`). With
  autoload off, a command of a module not imported is "not recognized", Management's `Join-Path` and Utility's
  `Select-Object` too. Utility is always imported first: importing CimCmdlets runs Utility's `Set-Alias`, NetTCPIP
  its `New-Alias` (from its `.psm1` files) and Appx its `Set-Alias`, and without Utility the peer, listener and
  uninstall scripts stopped on both runners (run 44827687986). A script that runs a vendor's installer keeps autoload
  on: that script may call any module.
  Test: `cli/src/lib/windows/powershellModules.spec.ts`.
- **A console process that listens for SIGHUP holds its console's close until it is killed.** The host closes a
  pane's console (`ClosePseudoConsole`) to end its process, and Node hears that `CTRL_CLOSE_EVENT` as SIGHUP. With a
  listener, libuv's handler sleeps so the loop can act (`src/win/signal.c`), and the process lives until Windows' own
  timeout or the host's kill; with none, it ends at once. The held pane listened for SIGHUP beside Ctrl-C and
  Ctrl-Break, so every respawn over it waited the host's 2 s grace (`RESPAWN_GRACE`, `pty/src/panes.rs`): six panes
  reopened after a reboot, two past the daemon's 5 s deadline (#4517's VM run). A process a respawn replaces listens
  for SIGINT and SIGBREAK only: the held pane (`windowsHeldPaneArgv`, `cli/src/lib/windows/engineStart.ts`) and a
  move's waiting pane (`moveWaitingArgv`, `cli/src/core/agents/hostMove.ts`). Tests:
  `cli/src/lib/windows/engineStart.spec.ts` ("ends on a hangup"), `cli/src/core/agents/hostMove.spec.ts` ("the new
  pane ends on a hangup"), `cli/src/lib/ptyHostBackend.restart.spec.ts` (a respawn over the held pane under 2 s).
- **A Store app's install folder is asked, never built.** The Store's ChatGPT app is package `OpenAI.Codex`, in
  `%ProgramFiles%\WindowsApps\OpenAI.Codex_<version>_<arch>__<publisher id>`: a folder named for each version, which
  a standard user cannot list. Its window is `ChatGPT.exe`'s, and it holds a Codex of its own,
  `app\resources\codex.exe`, newer than the `codex` on PATH, which no alias puts on PATH (VM, 2026-11-20). Ask
  `Get-AppxPackage` for the package's `InstallLocation` (`cli/src/lib/windows/storePackage.ts`). Tests:
  `storePackage.spec.ts`; `cli/src/cable/hosts/frontApp.spec.ts` (`ChatGPT.exe` in front is the Codex app).
- **A hook reads only its own parent chain.** One `harness-pty ps --json` read of the whole table took 49-51 ms on the
  VM (156 processes) and added 58 ms to every Codex hook at the median (2026-11-20). A hook runs on every turn: it
  reads `harness-pty ps --json --ancestors <pid>`, at most 9 rows, which opens only the processes on the chain
  (`cli/hook/notify.mjs`). Tests: `pty/src/ps.rs` (`chain`), `cli/src/hookNotify.spec.ts`.
- **A Codex hook's 5 s include PowerShell's start.** Codex runs a command hook with the session's shell, Windows
  PowerShell where there is no `pwsh`, and no setting of the hook changes that: `commandWindows` changes the line, not
  the shell. Its limit counts from that start: at 5 s (3 s for `Interrupt`, Codex's own cap, which cannot be raised)
  Codex ends the hook's whole tree, says `hook timed out after 5s` and goes on with the turn (read in Codex 0.172.0's
  source). So a slow computer can lose hooks, and that line is the sign. The daemon's hook takes 0.29 s on a Windows 11
  x64 laptop, 0.33 s with its `harness-pty ps` read (medians of 20, warm, 2026-12-01). On an ARM64 VM that
  macOS ran at background priority, 12 of 26 took over 5 s after a restart.

Claude Code's plugins on Windows (Claude Code 2.1.328 and 2.1.329, VM, 2026-11-20):

- **A mod reaches no named pipe and has no HMAC.** `$.http.fetch` refuses every `\\.\pipe\` `socketPath` as "a
  network location" before it connects; `crypto.subtle` holds `digest` alone, and `node:crypto` cannot be imported. A
  mod reaches Harness through `harness.exe` (`harness device claude inbox` and `attach`), which proves the daemon's
  token itself, and holds no token. Tests: `plugins/harness-device/test/device.test.ts` ("on Windows the follower is
  the install's harness.exe"), `cli/src/deviceClaude/inbox.windows.real.spec.ts`.
- **`$.process.run` of a missing absolute path does not reject.** It resolves with exit 1 and "The system cannot find
  the path specified." on stderr, so a `catch` never reaches a fallback. Look with `$.fs.exists` first. Test:
  `device.test.ts`, "no harness.exe in the profile: harness on PATH".
- **A plugin's command hook runs under Git Bash, else Windows PowerShell, and its failure can block.** With no Git
  Bash, a quoted path as the command is printed by PowerShell and runs nothing; Claude Code reads exit 127, and a
  `PermissionRequest` hook that fails or passes its timeout denies the tool call: every Write in that run was denied.
  A hook for both is one command both shells read, ending `exit 0`, with `"onFailure": "continue"`. Test:
  `cli/src/harnessDevicePlugin.spec.ts`.

## 3. Files

- **Harness's path settings and flags take a full path on this computer.** One rule, `refusedPath` in
  `cli/src/config/localPath.ts`, checked at every start for every setting in `HARNESS_PATH_SETTINGS` and at every path
  flag. Harness's own PATH lookups use `pathEntries`, a program Harness starts itself is named by its full path
  (`programPath`), and the home is `accountHome()`, the account's profile (the hooks' too). An agent's folder on
  another computer is taken from a drive letter it is mapped to (`refusedFolder`); the Desktop's folder picker, where a
  person chooses it, takes a share. The same rule is in the hooks and `pty/src/local_path.rs`, tied to one set of
  vectors. `localPath.guard.spec.ts` holds every reader to them. Tests: `localPath.spec.ts`,
  `cli/src/lib/windows/localPath.windows.real.spec.ts`.

- **A file's change time moves when its last handle closes**, after a rename that published it. Measured 2026-11-05: `ctimeNs`
  differed before and after `close`. Do not compare it across a close: three plugins were written and then reported as failed
  (`hookFileVersion` in `cli/src/engines/kit/nativeHookFiles.ts`).
- **A rename over a read-only file fails with `EPERM`.** A file we write read-only stops every later refresh unless it is made
  writable first.
- **A file's mode and owner say nothing.** Node reports every file `0o100666` (`0o100444` read-only), every folder
  `0o40666`, uid 0, and has no `process.getuid`, so a POSIX check refuses every file: the purge kept every Claude Code
  transcript of a data folder holding the legacy catalog, and 61 to 69 of the purge specs failed on the Dell
  (2026-12-08, #4919). Windows trusts a state file or folder by where it is (`requireWindowsStateFile`,
  `requireWindowsStateDirectory` in `cli/src/lib/secureState.ts`), the platform decided by `hostPlatform()`. Tests: the
  "on Windows" cases of `engines/kit/homeCatalog.spec.ts`, `engines/kit/homeAdoption.spec.ts`,
  `lib/handoffFiles.spec.ts`, `lib/handoffPublication.spec.ts`, `lib/publishedGridConfig.spec.ts` and
  `lib/sessionCheckpoint.spec.ts`.
- **A file Harness writes outside the profile is as open as its folder.** A POSIX mode is ignored, so a file inherits
  its folder's access: a repository on a second drive (`D:\src`) lets every account read it. Make such a folder private
  by SID with icacls before writing in it (`privateFolders`, `cli/src/lib/windows/privateFolder.ts`; a handoff's folder,
  #4946). Test: `cli/src/lib/windows/privateFolder.windows.real.spec.ts`.
- **An fsync through a read-only handle fails with `EPERM`,** and opening a file for writing changes its ctime. So a
  file is not flushed again on Windows, as a folder already is not (`directorySyncSupported`,
  `cli/src/lib/handoffPublication.ts`): every second handoff in a project was held (#4919). Flush a file through the
  handle that wrote it. Test: the "on Windows" case of `cli/src/core/handoffPublication.spec.ts`.
- **Git prints a worktree's path with forward slashes** (`C:/…/tree`, where `realpath` names `C:\…\tree`). Compare a
  path git prints to a real path with `sameWindowsPath` (`cli/src/lib/windows/guestShare.ts`), never as text: a fresh
  worktree read as unregistered, so its cleanup was never offered (`cli/src/lib/worktreeDeletion.ts`, #4919). Test:
  the "on Windows" cases of `cli/src/lib/worktreeDeletion.spec.ts`.
- **A spec's temp folder cannot be removed while a SQLite handle in it is open.** Close the cached readers first
  (`closeSqliteHandles`, `cli/src/lib/sqliteBuiltin.ts`).
- **There is no `ps`.** Read the process table through `lib/windows/processTable.ts`. A check that treats a failed `ps` as "gone"
  quietly does nothing on Windows: viewers piled up for that reason (`dsh/viewerLedger.ts`).
- **There is no `lsof`.** A process's open files and folder come from `harness-pty files --json`
  (`lib/windows/openFiles.ts`). A read that could not run is unknown, never "nothing open": `processView` answered an
  empty map without spawning, so the open scan never found a running Codex after a restart (Ken's VM, 2026-11-26).
  A process it left out that still runs (elevated, past a bound) is unknown too; one that exited holds nothing.
  Name a handle only when `GetFileType` says disk: `NtQueryObject` hangs on a synchronous pipe with a read pending.
  Read the process's children too: Windows has no exec, so a launcher's work runs in a child. OpenClaw's launcher
  respawns itself with `--stack-size=8192` and the child holds the state database, while discovery names the launcher
  (`nativeOpenFiles`, `cli/src/lib/nativeConversation.ts`).
  Tests: the "on Windows" cases of `cli/src/lib/sessionSearch/externals/support.spec.ts`, `pty/src/open_files.rs`,
  `cli/src/lib/openclawStore.spec.ts`.
- **A path checked, then opened, can be two files.** Node looks every path up whole again and cannot open without
  following links or name the file a handle holds. `harness send` reads its file through `harness-pty read-file`
  (`pty/src/read_file.rs`, `cli/src/lib/windows/hostReadFile.ts`), which reads only inside the account's temporary
  folder. It opens each name relative to the folder before it, from the root of the profile's drive in Windows' global
  names, and follows no link or junction below the profile folder: one is refused as `outside`. It judges the handle
  it opened by its final path, then reads through that same file reopened for reading, which keeps its names in place,
  and judged again.
  That folder is the account's profile folder (`GetUserProfileDirectoryW`) plus `AppData\Local\Temp`, never a `TEMP`
  an environment or the account's registry names. `read-file` runs from its own folder. The CLI gives it `SystemRoot`
  and a `PATH` of that folder's `System32` alone, and libuv copies a fixed set of the CLI's own variables Windows
  programs expect when they are missing (`TEMP`, `USERPROFILE`, `SystemDrive` and a few more): `read-file` reads none
  of them, and sets its own `SystemRoot` and `SystemDrive` before it names the folder. A host that cannot do the read
  fails closed (`FILE_READER_OLD`, with its cause).
  `harness send` runs only the installed terminal host, as every command's process table does
  (`cli/src/lib/windows/installedHost.ts`), and on Windows it runs no program it finds by name.
  Tests: `pty/tests/read_file.rs`, `cli/src/lib/windows/hostReadFile.spec.ts`, the Windows cases of
  `cli/src/messages/command.windows.spec.ts`.
- **What Git Bash runs has a parent that has gone.** Walking Windows' parent links does not reach it (`lib/windows/gitBashTree.ts`).
- **A file Windows writes is read in Git Bash as Windows wrote it.** `current-node` holds `C:\…\node.exe` and a CRLF,
  and `${x%/*}` cuts nothing from it: every store package's `harness_node` failed under `set -e` on a computer whose
  own Node was older (a customer's viewers, 2026-11), and the local AI packages' `node.sh` the same. Read it through
  `_harness_node_dir` (`store/tools/runtimes.sh`) and, in the local AI packages, which carry no `runtimes.sh`,
  `local_ai_node_dir` (`store/tools/local-ai/toolchain/node.sh`). Test: `cli/src/lib/windows/gitBashNode.spec.ts`.
- **An unsigned program can be blocked outright.** Smart App Control (Windows 11) blocks an `.exe` or `.dll` without a valid
  signature, and a blocked `harness-launch.exe` means Harness cannot start, so cannot update itself either (2026-11-09,
  Code Integrity event 3077 at a customer). Nothing installs, updates to or promotes a terminal host unless every file is
  signed ([Windows code signing](windows-code-signing.md#only-signed-terminal-hosts-reach-a-computer)). The Desktop app
  reads the signatures of `bin\harness.exe` and `bin\harness-launch.exe` at start and sets the CLI up again when they
  are not the release's (`_windowsProgramsSigned` in `desktop/lib/bootstrap/environment_provisioner.dart`). Whether Smart
  App Control blocks a given unsigned file depends on its reputation (a fresh unsigned program ran on DESKTOP-0TFH0OJ
  with it on, 2026-11-11), so read the signature; a trial run proves nothing.
- **`Get-AuthenticodeSignature` needs its module imported by path** (`$PSHOME\Modules\Microsoft.PowerShell.Security`): a
  PowerShell 7 `PSModulePath` makes 5.1 autoload 7's module, as with `Get-FileHash`. A file that is no program at all
  reads `UnknownError`, not `NotSigned`.
- **A watch hears no write to a file another process holds open.** A probe wrote 5 lines into a file a second process
  held open: `fs.watch` saw none of them, and one event once the file was closed; `fs.watchFile` saw all 5 (VM,
  2026-11-20). VS Code holds its output channel's file open, so the gate's scroll cases timed out. To follow such a
  file, read its size (`watchFile`). Codex holds its rollout open from its creation, so the core's Watcher follows every
  tailed transcript by its size on Windows, one timer for all (#6110). Tests: the real-VS Code gate's scroll and page
  cases (`plugins/harness-device-vscode/gate/realVscode.gate.ts`), the "following by size" cases of
  `cli/src/watcher/watcher.spec.ts`, and `cli/e2e/codexTurnsWindows.e2e.ts`.
- **A folder watched by an 8.3 short name aborts the process at its first change.** libuv asserts that each change's
  long path starts with the folder it watches (`Assertion failed: !_wcsnicmp(filename, dir, dirlen)`,
  `src\win\fs-event.c`). A console session's TEMP was `C:\Users\HXDIAL~1\AppData\Local\Temp`, and the core, which runs
  every service on Windows, crashed at its first change; with TEMP in its long form the same run passed (VM,
  2026-11-20). A watch of a file is never checked so, but chokidar watches the nearest folder of a file not there yet.
  Every folder watch (`fs.watch`, chokidar) is given its path through `pathToWatch` (`cli/src/lib/pathToWatch.ts`): a
  path with a `~`, as every short name Windows makes has, is watched by its long name; any other as given. Tests:
  `cli/src/lib/pathToWatch.spec.ts` and the "on Windows" cases of `watcher/watcher.spec.ts`,
  `core/engines/liveWatcher.spec.ts`, `cable/hosts/folderWatch.spec.ts`, `dsh/verdict.spec.ts` and `dsh/viewer.spec.ts`.
- **A deleted file's name can stay listed.** After an uninstall one file stayed `STATUS_DELETE_PENDING` (0xC0000056):
  `hook-token` at 0.6.87, `computer-id` at 0.7.3 (2026-11-30). No process held it, and a restart of the computer freed
  it once; why is not known. Until then the folder still lists the name, and every open of it fails with
  EPERM. So a failed `lstat` or open is never "gone", and neither is a delete that returned: read the parent folder's
  listing (`removeInline` in `cli/src/lib/uninstall/removal.ts`). Tests: the `removeInline` cases of
  `cli/src/lib/uninstall/removal.spec.ts`, and "the inline removal pass" in `removal.real.spec.ts`, which deletes a
  file another process holds open.
- **A folder on a computer that does not answer holds a call for 43 s.** A saved agent whose folder was on a network
  share of such a computer held the core's start past the master's 30 s bound, so the master killed it as hung, and a
  few starts later the core was in safe mode. Measured 2026-12-02: a synchronous `stat`, `realpath` or `exists` on a new
  such computer took 43 s and blocked the whole core; the next on the same computer took 3 ms, as Windows remembers the
  failure for a while. An asynchronous `stat` frees the event loop but holds one of libuv's four pool threads for those
  43 s, so from the fourth such computer on a `stat` on `C:` waited 43 s too. The services run in the core's process on
  Windows, so any code there that touches an agent's folder or its repository's git folder asks the folder check
  (`cli/src/lib/folderCheck.ts`) before any synchronous call on it: `checkFolder` for a background or periodic read,
  which answers from memory, and `checkFolderAgain` or `folderNotAnswering` (`cli/src/lib/workspaceCheck.ts`) for a
  person's request, which asks with a fresh call. On Windows the check bounds each caller at 2 s, makes one call per
  root, holds at most two pool threads on roots not known to answer, and remembers a root that did not answer. Tests:
  the "Windows" cases of `cli/src/lib/folderCheck.spec.ts`, among them "a share that does not answer is not-answering
  at the bound", "one call per root" and "at most two calls on roots not known to answer"; and
  `cli/src/folderReads.spec.ts`, which lists the reviewed synchronous fs and child_process calls in the files that ask
  the check, each with its reason, and fails on a new one.
- **A file's id can pass 2^53, and a Number rounds it.** An NTFS file id is a 48-bit record number under a 16-bit
  sequence number. Once a reused record's sequence reaches 32 the id is above 2^53, and a JS Number keeps it only to
  the nearest 2, 4 … 2048: on Windows 11, 10414574138342295 read as 10414574138342296 (`cli/src/testing/largeFileId.ts`).
  Two files then read as one: two Hermes profiles' stores folded into one, and 16 of 18 sessions were found (#4924's
  Dell run, #5007). Read `dev` and `ino` from a `{ bigint: true }` stat, build a `dev:ino` key with `nativeFileKey`
  (`cli/src/engines/kit/nativePaths.ts`), and compare times as `mtimeNs`/`ctimeNs`. Test:
  `cli/src/architecture.fileIds.spec.ts`, which fails on a number `ino` or `inode` anywhere in `cli/src` but the places
  its `HELD` list keeps, each with its reason. The hook `cli/hook/notify.mjs` is outside it and follows the rule by hand.

## 4. Screens a person sees

- **A mouse has no sideways scroll.** Anything that overflows sideways needs arrows and the wheel, or what falls off the end looks
  deleted (`scrollsTabsByMouse` in `desktop/lib/widgets/workspace_tab_scroller.dart`).
- **A window that nobody asked for is rule 1.** A prompt nobody can answer in a hidden pane is its sibling: answer the exact screen
  safely or fail the start with a reason.
- **A link may have no handler, and opening it anyway shows a window.** After a silent install, VS Code's and Cursor's
  `vscode` and `cursor` had no handler until each editor had started once. `ShellExecuteExW` with
  `SEE_MASK_FLAG_NO_UI` on a scheme with none returns TRUE and opens "Pick an app" (`OpenWith.exe`), and a second call
  while it was open did not return within 120 s (VM, in the person's session, 2026-11-20). Ask `AssocQueryStringW` for
  the scheme's `PROGID` first and refuse the link when there is none: `COMMAND` and `EXECUTABLE` find nothing for a
  packaged handler (the ChatGPT app's `codex`), `PROGID` answers for both kinds (`harness-pty open-link`,
  `pty/src/raise.rs`). Only the person's session shows the picker: over SSH the old build answered `refused` too.
  Tests: `pty/src/raise.rs` (`the_link_code_asks_for_no_ui`, `the_link_code_asks_for_a_handler_before_opening`),
  `pty/tests/raise.rs` (`a_link_with_no_handler_is_refused`).
- **Windows scales by 125%, 150% and 175%; a Mac by 200%.** A line drawn in logical pixels can then end inside a device
  pixel, and two neighbours that each cover part of it let what is behind show through. In the terminal this put a
  dark stripe between OpenCode's panel rows every 20 device pixels, and a gap in its `┃` bar at every row (measured
  2026-11-12 on a PC at 125%). The terminal grid sits on whole device pixels (`wholeDevicePixels` in
  `desktop/third_party/xterm/lib/src/ui/painter.dart`), and box drawing is drawn from cell edge to cell edge
  (`box_glyphs.dart`), as native terminals do. Tests: `desktop/test/terminal_row_seam_test.dart`,
  `terminal_box_glyph_test.dart`, at every scale.

## 5. Testing on Windows

- **The Windows viewer reads its address on page completion.** With WebView2 installed, a viewer
  could fall back to the browser because `webview_win_floating` 2.3.2 throws when registering
  `onUrlChange`. Use the adapter's page-completion callback and show the WebView2 installation hint
  only when the runtime probe reports it missing. The regression mounts the locked Dart adapter and
  delivers a page-completion event through its native channel. [Viewer regression](../desktop/test/web_pane_windows_test.dart)
- Pin every injected platform flag in a fixture. Setting `isMacOS` and `isLinux` leaves `isWindows` at the host default:
  the Unix Node 22 readiness fixture then checked for a Windows terminal host and failed on both Windows architectures.
  `desktop/test/environment_provisioner_test.dart` sets all three; the Windows fixture does the same in
  `environment_provisioner_windows_test.dart`.
- A function given another platform's path module passes it to every path helper it calls. `homePath` read with the
  host's own, so on both Windows architectures `forbiddenDirs`' posix cases fenced `/tmp/c` as `C:\tmp\c` (run
  44827687986). Test: the posix case of `cli/src/config/envFields.win32.spec.ts`, under Windows' `node:path` on any
  host.
- Test in the person's session (session 1) and in the signed build. Windows behaves differently in session 0 and for an
  unsigned file.
- **Over SSH a standard user is denied CIM.** SSH is a network logon, and CIM refuses it: `Get-CimInstance` and the
  `ScheduledTasks` cmdlets, which go through CIM, fail, and so does `taskkill` (it lists processes through WMI: `Access
  denied`, nothing ended), while `Stop-Process` on one pid works. A test tool starts its task through the Task
  Scheduler's own COM object (`Schedule.Service`), an interactive logon with no password stored, and knows the account
  is signed in when the task starts: one that stays "has not yet run" (`0x41303`) has no session to run in. Not
  `quser.exe`: Windows Home has none. A tree is ended by `taskkill /t` in a task of its own in the session
  (`cli/scripts/windows-dial-e2e/console.ps1`). Test: the VM run of `console.ps1`, as the VM's standard test user and as
  the user at its console.
- Smart App Control blocks a local `flutter build windows` (Bad Image on `flutter_windows.dll`). To show a Dart-only
  change before a release, copy the installed signed version folder and replace only `data\app.so` and
  `data\flutter_assets` with a release build made by the same Flutter version (`FLUTTER_VERSION` in
  `.github/workflows/release-desktop.yml`) from a commit with the same native code and plugins. `app.so` is not a
  program Windows checks.
- `SendKeys` Ctrl+Shift chords do not reach the app. That is the test's fault. Send real key events (`keybd_event`).
- Claude Code on Windows takes a pasted image on Alt+V, not Ctrl+V.
- Check the machine chip says This Computer before you start anything: a new Harness can default to another machine.
- **The daemon's ready lines are in `harness.log`, not on stdout.** Under the Windows launcher a master whose output is
  not a terminal writes its lines and its children's to the data folder's `harness.log`: `start -f` printed its first
  line only, and a harness waiting on stdout for the port waited 90 s. Follow `harness.log` from where it ended at the
  start (`cli/e2e/harness/windowsDaemon.ts`). Test: `cli/e2e/dialWindows.e2e.ts`.
- **The terminal host outlives `harness stop`, by design**, as tmux does, and holds its lock in the pty home, so a
  test's root cannot be removed while it runs. End it as `harness uninstall` does
  (`cli/src/lib/uninstall/ptyHosts.ts`). Test: `cli/e2e/dialWindows.e2e.ts`, which leaves no root behind.
- Files and secrets: read a config file by key name. Never print `config.toml` or similar: it can hold a plain API key.

## 6. Words

Windows people read "Windows" or "this computer", never "Mac", "Finder", "Terminal.app" or `~/`. Text shared by all
platforms says "this computer". See the [Naming System](naming-system.md).

## When you find a new one

Add it here in the same change as the fix: what happened, what was measured, the rule. Add a test that fails if it comes
back, where a test can catch it. A note alone did not stop the last one.
