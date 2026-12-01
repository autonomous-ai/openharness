# An engine's plugin command is never killed while it may be saving a login: design

One pull request, the third of three. PR 4685 merges first: its uninstall runs its engine commands through a way of its
own that sends no signal. Then the rate-limit read's pull request brings the start every engine run shares
(`cli/src/lib/engineProcess.ts`). This one builds the commands on that start and replaces 4685's own way, so there is one.

## Intent

Harness runs `claude plugin ...`, `claude mcp list` and `codex plugin ...` on the person's own engine homes. Each has a
time, and at the end of it Harness ended the command. Those commands can renew the person's login, and a renewal that is
ended between the server's answer and the save costs the person their login. Harness must not be able to cause that.

**Goals.** No signal from Harness, and no exit of a Harness process, ends such a command. A hung one blocks neither the
daemon, an uninstall nor the person for good, and does not pile up. When one is left running, it has a name, a log line
and a state someone can act on.

**Not here.** The engines' other commands (the rate-limit read, one-shot runs, model lists, sign-in: another pull
request, on the same runner). Agents' own panes. A command that only answers `--version` or `--help` outside the files
below. The VS Code and Orca commands: no engine login.

## What is known

From Codex 0.172.0's public source (tag `rust-v0.172.0`, 3d86e43), this repository, and the other pull request's
measurements (containers, dummy logins, once a case unless said; nobody has seen a real login lost this way).

| Claim | Shown how |
|---|---|
| `codex plugin add`, `list` and `remove` load the login and may renew it (`cli/src/plugin_cmd.rs`, `login/src/auth/manager.rs`) | read |
| `codex plugin marketplace add`, `list` and `remove` may renew it too, by the cloud config they load (`cli/src/marketplace_cmd.rs`, `cli/src/cloud_config.rs`) | read |
| A renewal's own time is 45 s, and its save waits up to 5 s for a lock | read |
| `codex --version` loads no login | read |
| Codex drops the cloud config's load by itself at 20 s, whatever Harness does | read; not ours to change |
| Whether a kill of a plugin command has lost a login | not shown |
| Claude Code 2.1.332 renews in `plugin list|install|enable|disable|uninstall`, `plugin marketplace list|add`, `mcp list` and `auth status`; not in `--version` | measured |
| `claude mcp list` waits for the renewal and saves it, 25 s | measured |
| A `claude plugin` command gives up a slow renewal by itself at about 8.5 s and exits 0, however its stdin is given | measured (`plugin list` 5 of 5, the others once; Linux arm64); Claude Code's own, not ours to change |

Where Harness ends or cuts off such a command today: at its time (SIGKILL in `devices/claudePlugin.ts`, SIGTERM in
`lib/connectors/elsewhere.ts`); when it writes too much (both); by Ctrl-C or a closed terminal (the process group); when
its starter ends (the tie and Windows' job end it; elsewhere its output pipe breaks); on waking from sleep, when the
time has passed; and when `harness logs export` ends the `harness device` command that started it.

## Approaches

- **A, chosen: a session of its own, output to files, a record of what runs.** The command needs nothing from its starter,
  so nothing of the starter's can end it. No extra process off Windows.
- **B: a small keeper process beside each command**, which holds a lock and its output. A lock the OS frees and a bound
  on output, for about 40 MB a command on every OS and one more process that can die under it.
- **C: Codex run with no login** (`-c cli_auth_credentials_store="ephemeral"`). Nothing to lose, but the marketplace
  commands would then skip an organization's cloud policy, Claude Code has no such switch, and agents run with their
  default settings. Harness editing the engines' files itself is out too: each engine's own commands own them.

## Decided

### 1. One runner

- **start** (not here): `startEngine({ file, args, env?, cwd?, platform?, stdin, stdout, stderr })` answers
  `{ child, pid, ended }`. A session of its own, no tie, no time, no signal, no output bound, stdin never closed for the
  caller. On Windows a hidden Node starts the engine and passes on its stdio and exit code; `pid` is that Node's, and it
  lives exactly as long as the engine. It finds what an npm shim runs, throws `WindowsProgramRefused` for any other
  batch file and `ENOENT` for a missing program.
- **run** (here, `cli/src/lib/`): one command, its stdin closed, its output in two files of a folder of its own in Harness's
  data folder, which only this account opens, the answer
  as `{ code, stdout, stderr }`, with `refused`, `timedOut`, `busy` or `unrecorded`. At its time the caller gives up: `timedOut`, and
  the command is *left*. Output is read up to the caller's bound (1 MiB devices, 4 MiB connectors); past it the answer
  has no code, and the command still runs to its end. An output file past 16 MiB is emptied (it is written in append
  mode, so the command writes on at its new end) and said once in the log: looked at when a command is left, at each
  later call, and each minute, only while one is left, in the process that left it while it lives and in the devices'
  process, which looks for one at each of its passes. A disk its output filled is freed first.

A command runs in the engine's home it is pointed at, else in the home folder: never in the folder it was asked from, which
it would hold open and whose project settings it could take.

Everything goes through *run*: `claudeRunner` and Codex's use of it (devices' setup and updates, Orca's homes, `harness
device claude|codex`, the uninstall), and the connectors' `codex plugin list|add|remove` and `claude mcp list`.
`claudePlugin.ts`, `codexPlugin.ts`, `deviceClaude/`, the uninstall's dial step and `elsewhere.ts` start no process
themselves: a test fails when one imports `node:child_process` or the tie. 4685's own way is deleted. `--version` in
these files goes the same way: one way, and Claude Code's is not known to be safe.

### 2. One at a time for an engine

Two commands of one engine never run at once from Harness, whatever the home and across all its processes (devices,
connectors, core on Windows, the `harness` command, the uninstall). Homes can share a login in ways Harness does not read
(it names and reads no login), and two renewals of one login can lose it as a kill can; so the engine is the unit. The
price: with several accounts, a command hung in one makes every account of that engine wait. The other engine goes on.

- **The record** (`cli/src/lib/`, a file of its own; the other engine commands may count in it under their own kind).
  In Harness's data folder, one entry a running command: kind, engine, the command in fixed words (`plugin add`), its pid and start, its starter's, the boot it runs in, when it began and when its time is up. No
  path, output or argument. The *command* holds it: it counts while that process lives, so a restarted daemon sees it. A
  reused pid is told by its exact start, never by a clock, and what ran in an earlier boot has ended. It
  is written before the command is started and completed with its pid after, both under one short lock.
- **Waiting.** A call waits up to 15 s for a command of its engine whose time is not up, even when its starter is gone
  (an uninstall just stopped the daemon), then is `busy`. Its own time starts once it runs. Past that command's time it
  is `busy` at once.
- **Left**: its time is up, or its starter is gone, and it runs.
- **Hung.** Never ended, however long: a save can wait on a person (a keychain prompt). Its engine stays busy until it ends
  or the computer restarts, and the person is told that way out (section 3). A second command is not started beside it,
  however long it has run, because nothing is known to keep the two apart. Read: Codex takes a file lock for the save
  and saves only over the tokens it renewed from, but holds no lock across processes from the request to the save, so a
  second command can renew with a token the first has already spent. Not known: what the server does then. Claude Code has
  files that lock a renewal; what a second command does beside them is not known.
- **Bound.** At most one command of an engine runs, so at most one is ever left: two on the computer.
- **Not recordable** (the data folder cannot be read or written, the disk is full): nothing is started, and the answer is
  `unrecorded`, with the error's code, never `busy`. Each caller says that cause: "Harness could not write its data folder
  (ENOSPC), so it did not run Codex.", and the setup counts `failed · record ENOSPC`.

An entry whose process is gone leaves at the next call, its output files with it; the starter removes both as soon as the
command ends while it lives.

### 3. What each caller does

`timedOut` and `busy` are one thing to a caller: not known, and not over.

- **All the plugin code.** With a command of that engine still running it makes no other call of it and writes no trust
  record. "Nothing to take out", read from a home's file then, is not an answer: a removal fails `busy`. An install that
  timed out is not followed by its marketplace update. Harness's other writers (hooks, MCP entries, the skill's file) are
  as they are: they race a running engine's own writes today, and no login is in them. Harness's marketplace folder is
  written and removed as now; at worst a left add fails.
- **Dial setup** (devices). Counted `failed · still running` or `failed · busy`, its hour waited. An install the setup
  left, still running when the person disables, is owed: taken out at a pass after it ends, as a failed undo is now. A
  Codex home it was left in, or where its undo failed, is recorded at once, as not set up, so a later `disable` or
  uninstall finds it.
- **The line.** Wherever a person is told, it names the command and for how long: "Codex has been working (plugin add) for
  3 minutes. Try again in a minute."; over 10 minutes: "Codex has been working (plugin add) for 3 hours. If it does not
  end, restart this computer." One line, the same for every caller.
- **`harness device ... enable|disable`.** Fails with that line, said once, and asks no other home. The removal's mark
  is saved first, as now.
- **Uninstall.** As 4685 has it: names the command, asks that engine nothing more, ends on time, exit 1. Every
  command the record holds, whoever started it, is named on screen before the data folder goes. On Windows the
  left command's Node can hold `runtime`: the same line says what may stay in Harness's folder, and to restart this computer before
  installing again.
- **Gmail, Calendar, Drive, Microsoft 365.** The list: with the turn not had, what the engine last
  held is shown (in memory, until a connect or a remove that worked), else unknown, as now. Connect and
  remove: that line, at once when the engine's command is past its time.
- **`harness logs export`.** Unchanged. The statuses it runs ask no command that may hold the login (section 4).

### 4. Seen

- A log line when a command is left (`[engine] codex plugin add left running after 60 s · pid 123`), and one when a left
  command is found ended. No path, argument or output. A one-off command (`harness device ...`, the
  uninstall) says its line and logs nothing.
- `harness device claude status` and `codex status` read the record first and have `running`: a list, for that engine, of
  each command's words, pid and minutes; left out when empty. `claude status` runs no `claude plugin list` any more: it asks
  `--version` alone, and nothing beside a running command, and "installed" and "enabled" are what the person's settings say.
  What was not asked is null. The status never waits for a turn. The log bundle carries both already.
- The setup's daily tally counts the two reasons.

### Limits, not fixed here

- Codex's own 20 s drop of a renewal on a marketplace command. Never put in words to the person.
- Claude Code's own giving up of a renewal slower than about 8.5 s in its plugin commands. Harness adds no end to it and
  cannot prevent it, but for running fewer of them. Never put in words to the person.
- A power-off, the end of the person's session, and a kill from outside Harness.
- A command typed in a Harness pane (`harness device ...`) whose pane the person stops: the core ends what runs in a
  pane it stops, and on Windows the pane's job does. The core is not changed for it. The same for a Windows SSH session, and on Windows for
  what `harness` starts under the Harness Device app, which ends what it runs with it: a start outside its job (through
  `harness-launch.exe`) is work of its own.
- With no process left that looks (a one-off command gone, no devices process), a left command's output is bounded at
  the next call only.
- A starter that dies between the start and the pid leaves a command the record does not hold.
- An install left by `harness device ... enable`: after a `disable` that said its line, the plugin stays until the next
  `disable` or uninstall.
- A disk full to its last block: the dial's own setting cannot be saved, which `codex enable` says first ("Could not save
  the dial setting."). APFS full to its reserve can refuse even to empty a file: the room comes back when the command ends.
- macOS: while a starter is stopped (Ctrl-Z) its ended command reads as running to other processes, until it goes on.
- An older CLI after a rollback reads the version of a home that is "not set up" as an older one, and updates there.
- A start that could not be read (the process table, `ps`) is not read again: with a reused pid, the engine stays busy until
  that process ends or the computer restarts.
- A second daemon on another data folder does not see this one's record, nor does an install made after an uninstall
  that left a command running.

## Constraints

The core is untouched. macOS, Linux and Windows. No new setting. Tests use fake engine programs in temporary homes;
no real engine runs. Public text says what this title says. A cold path: a command's start is measured before and after
on macOS and Windows: its time, and on Windows the memory of the extra Node, while a fake command runs. macOS, 50 runs: median 5.1 to 12.9 ms, p95 7.3 to 16.4 ms.

## Tests that must fail first

Runner, with a fake program that records each signal and its end: at its time it gets none and ends by itself; with too
much output; when its starter is ended by SIGKILL; when its starter's process group gets SIGINT and SIGHUP; its answer
when it ends in time. A Windows spec of the same on CI's Windows job. Record: two processes, one engine, two homes, never two at
once; a wait of at most 15 s; one past its time answers busy at once, for as long as it runs; a dead starter's;
one hung, seen again by a new process (a restarted daemon): still listed, still said, none of that engine started, the
other engine's started; the 16 MiB; a dead entry and a reused pid leave; an unwritable folder starts nothing. Callers: each line of section 3. The import rule of section 1.

## Design (docs/feature-design-rules.md)

1. **Growth.** Entry: created before a start; gone when its process ends (its starter, or the next call by anyone).
   Left: kept while it runs, at most one an engine. Lost starter: kept while the process runs. Uninstall without `--keep-data`:
   goes with the data folder. Output files: with their entry.
2. **Concurrency.** One short lock on the record file. Invariants (one an engine, recorded before it runs) are
   decided and written under it. A holder that dies leaves a lock told stale by its process.
3. **Read cost.** One small file a call, and a liveness check an entry; no read on an idle daemon.
4. **Scale.** 64 homes is the devices' own bound, run one after another as now. The first sign: the tally's `busy`.
5. **Compatibility.** An older CLI ignores the record and does what it did. `running` in `status --json` is a new
   optional field; its readers are the log bundle (prints it whole) and the plugins, which read other fields.
6. **Migration and rollback.** None; a rolled-back CLI leaves one small file.
7. **Audience.** Local file, owner only. No path, argument, output or account in it.
8. **Identity.** Runs as the person's own account, as now.
9. **Failure.** Section 3 and 4.
10. **Platforms.** macOS, Linux, Windows. Windows: one more hidden Node a command; the SSH limit above.

## Left to the builder

Names, the lock's helper (an existing one), how a wait across processes is woken (bounded, only while waiting), how the
owed install is kept, the temporary folder's layout.
