# A Codex rate-limit read is never ended while it may be saving the login: design

One pull request: the rate-limit read, and the start of an engine process that nothing of Harness's ends. The
engines' other commands follow in their own pull requests on the same start. Requested by harness-pm, 2026-11-30.

## Intent

Harness asks Codex for its rate limits by running `codex app-server` in the person's own Codex home. Codex may renew the
login while it runs, and Harness ended the process group with SIGKILL after every read and at 10 s, and by SIGTERM from
the tie when the daemon went. Whatever Harness does, a renewal the server has answered must be saved.

**Goals.** No signal from Harness ends a read. A read that takes longer than 10 s still delivers its number. A read that
never ends neither piles up, nor blocks the daemon, and one in one home does not hide another home's numbers. When something is left running it
has a name, a log line and a state the person can act on. The numbers people see come no later than today.

**Not here.** One-shot runs, Claude Code's lists, the provider move, `codex queue`, sign-in, status and the other
engines (the next pull requests). Plugin commands (plugin-no-kill's pull request, on this start). Agents' panes (the core).
The shared app server of an older Codex (`engines/codex/nativeControl.ts`): its proxy only carries bytes.
The second runner, `devices/runToEnd.ts`'s: plugin-no-kill is what removes it (Code standards 1 and 2).

## What is known

**Read** in Codex rust-v0.172.0 (3d86e43) and in this repository:

| Claim |
|---|
| `account/rateLimits/read` gets its answer after the login is renewed and saved, when it was due |
| On end of input Codex drops a request still running after 30 s, and off Windows ends itself by 45 s. Windows has no 45 s |
| A renewal's own time is 45 s; Codex itself gives up on its cloud config at 20 s and cuts the renewal under it |
| The daemon keeps a read for 3 minutes a home, a failed one too. Desktop asks every 5 minutes while in sight, the account picker up to 8 homes at once, the phone's Usage page every minute while open |
| Nothing in the repository asks `usage_read` from a router; the comment in `usage.ts` that says so is stale |

**Measured** in a Podman container (2 CPU, 4 GiB) with no network, a dummy login and a local stub provider; codex 0.172.0
and 0.166.0 Linux arm64 from npm. **No real login has been seen lost by any of this**; the stub is not the vendor's
server. Runs in brackets.

| Case | Result |
|---|---|
| Read with a login not due (1, both versions) | answer at 0.14 s; input closed; the process ended by itself 5 s later, about 93 MB, no CPU meanwhile |
| Login due, 2 s renewal (1, both) | the renewal starts about 30 ms after the start, before `initialize` is answered; saved; then the answer |
| SIGTERM to the group during that renewal (5 on 0.172, 1 on 0.166) | ended at once every time, the renewal cut, the file unchanged |
| SIGKILL during it (5) | the same |
| Stopped after the server spent the old token and sent the new one, killed, run again with the old file (5) | every time the old token is refused: that login is gone |
| Input closed during the renewal (1, both); every pipe closed (1) | saved, then the process ends by itself |
| 25 s renewals (1) | Codex cuts them itself at 20 s; the answer, an error, comes at 65 s |
| 8 readers at once, as the picker starts (3) | last answer 0.3 to 0.6 s; peak proportional memory 162 to 177 MB (one reader: 93 MB), for the 5 s they live |
| The same with at most 3 at once (1), 2 at once (1) | last answer 10.3 s and 15.4 s, because each place is held 5 s; peak 120 and 107 MB |

## Approaches

- **A, chosen: start it in a session of its own, untied, and end it by closing its input once it has answered.** The
  process needs nothing of Harness's to end, and nothing of Harness's ends it.
- **B: send SIGTERM and wait.** Codex's handler is not set while it starts, which is when the login is renewed
  (measured), and an older Codex or Windows ends at once.
- **C: keep one app-server running and ask it repeatedly.** No start per read, but a daemon-long process that holds the
  login, and Harness has to notice it has gone stale. More state for a number read every few minutes.
- **D: close the input at once and wait.** Codex drops a running request 30 s after its input ends, less than a
  renewal's 45 s.

## Decided

### 1. The start: `cli/src/lib/engineProcess.ts`

How an engine process that may hold the login is started (agreed with plugin-no-kill, whose pull request builds its
commands on it): new ones start here; `docs/windows-rules.md` names those that do not yet.
`startEngine({ file, args, env?, cwd?, platform?, stdin, stdout, stderr })`, where stdio is `'pipe'`, `'ignore'` or an
open descriptor, gives `{ child, pid, ended }`.

- A session of its own (`detached`), not tied, no timeout, no signal, no output bound, no input closed. Unref'd: the
  process that started it can exit while the engine runs. A pipe breaks then, and a write to it can end the engine: one
  that must go on and save gets a descriptor or `'ignore'` for its stdout and stderr.
- Its limits: stopping an agent signals every descendant by parent link, and on Windows the pane's job ends its members
  when the pane closes. A start made by a command inside an agent's pane can be ended there. On Windows a command the
  Harness Device app starts (`harness logs export`, for example) also runs in a job, which ends its members when it
  closes, and a detached start does not leave it.
- Windows: a small hidden Node starts it, detached to outlive the daemon, its child with a hidden console
  (`docs/windows-rules.md` rule 1), as `engines/kit/windowsInstall.ts` does. Its stdio passes straight through, its exit
  code is the engine's, and nothing ends it: the engine is in its job. `NODE_OPTIONS` is the engine's alone. `pid` is that
  Node's.
- `file` is a name or a path and is looked for first, on every OS, with an interpreter check as `lib/tied.ts`
  `startable` (moved there if it must be shared): not found throws `ENOENT`, so a caller can say "not installed".
  A folder is not a program. Windows resolves an npm shim through `windowsProgram`, which throws `WindowsProgramRefused`.
- `ended` is the engine's exit code, or null when it could not start or ended by a signal. Neither a late start failure
  nor a pipe's error surfaces as an unhandled `error`.

### 2. The read: `cli/src/lib/codexRateLimits.ts`

- **End.** Input stays open until Codex has answered or refused; then it is closed. Nothing ever signals it.
- **No answer.** A reader is *overdue* once 10 s have passed since its start. A caller that comes before that waits for
  the answer, at most until then; one that comes after it, or joins an overdue reader, gets `{ ok: false, reason: 'late' }`
  at once, so it never holds up the rest of the reply (Claude's figures are in it). The read goes on and, through
  `settled`, delivers its answer to `usage.ts`. At 3 minutes unanswered the input is closed: Codex ends itself within 45 s
  off Windows, and the read has `failed`.
- **One a home.** A home has one reader. While it has not answered, every caller shares it. Once it has, the answer serves
  any caller for 60 s (a reader lives 5 s past its answer). After that, one that answered, had its input closed and still
  runs does not block its home: the home may start one more. Two is the most a home has. A reader that never answered,
  closed at 3 minutes and still running, does block it (`busy`): it may still be saving the login.
- **Bound.** A reader is *left* when it still runs 60 s after its input was closed (a slow renewal, measured at 65 s, is
  not left). With 8 left none starts, in any home: `{ ok: false, reason: 'busy' }`; readers already running can still become
  left. No cap on readers at once: 8 cost 177 MB for 5 s, and a cap of 3 makes the picker's last number 10 s late.
- **Account of it.** `[usage] codex read left running 60 s after its input closed · pid N`, and `… ended` when it goes. One line each, no
  path, output or account.

Readers that outlive a daemon restart get end of input with it and end by themselves; one that ignores it is not counted
by the next daemon. The record plugin-no-kill adds for its commands will carry these too, in the next pull request.

### 3. `cli/src/services/usage.ts`

- A read that is `late` or `busy` is not kept for 3 minutes: the next ask asks again, and an answer is `late` at once while
  its reader is overdue. A late answer that arrives is kept from then, for 6 minutes, past Desktop's 5-minute poll; a timely
  one for 3, as now.
- `unreachable` says what is so (the apps read it once they are changed, section 4) and what to do, in the words this file already uses:
  - late: "Codex has not answered yet on this machine. Its allowance shows when it does."
  - busy, up to 10 minutes since that home's oldest reader started (or, past the 8, since the oldest left one started):
    "Codex is still running an earlier read on this machine. Try again in a minute."
  - busy, longer: "Codex has been busy for 3 hours on this machine. If it does not end, restart this computer." The duration in
    whole minutes under an hour, else whole hours, as plugin-no-kill words it.
- The reply's shape does not change: an app of any age reads `unreachable` and ignores a message it does not show.
- The stale "router" comment goes.

### 4. What a person sees

Nothing new in the normal case. A read that misses 10 s delivers no number to that ask, as today; the number is kept once it
comes, and the next poll (Desktop 5 minutes, phone 1) shows it, where today the read was killed and nothing was kept.
A number that came in time comes exactly when it does today.

Desktop and phone drop the `unreachable` message today (`remote_usage.dart`) and show their own words, so `late` and `busy`
reach the person through the log line and the reply, not through the app, until the app is changed. That change is two
lines in each app and is proposed as its own pull request.

### Old Codex and Windows, said plainly

- **Codex 0.166.0** behaves as 0.172.0 in the four cases measured. Older versions were not looked at. One that ends at
  once on end of input loses nothing here, because the answer is already in.
- **Windows lookup.** `usage.ts` gives a copy of the environment, where Windows names are case-sensitive and `PATH` is
  `Path`. `engineProcess.ts` looks the program up with `windowsLaunchCandidates` over the copy's own spelling of the name
  (`lib/binaryOnPath.ts` unchanged: it is in the core's file list), each folder without quotes and made a full path from
  the starter's own folder, then `windowsProgram`; a name that finds nothing throws `ENOENT`. A Windows test covers `Path`
  with a bare npm-shim name.
- **Windows** has no 45 s: after end of input Codex drains for up to 30 s + 10 s + 10 s of its own and then tears down
  its runtime, which is unbounded in what was read. A reader that never ends there is *left*, counted, logged and, past
  the bound, makes its home `busy`. It is never ended. The process that started it, if the daemon goes, is the small Node,
  and the engine goes on: nothing on Windows ends it except its own end or a restart.
- **Windows uninstall.** It can meet a reader that outlives the daemon. The small Node is the daemon's own node.exe, which
  Windows does not delete until the engine ends: a hung reader keeps the managed node.exe, and the uninstall does not know
  of it until plugin-no-kill's record feeds it.
- **Daemon exit.** It closes every pipe, and the engine runs to its end. During a renewal at start-up, which is where it
  happens (measured), Codex does not look at its input and saves; afterwards it drops a request still running 30 s later
  and exits at 45 s, so a renewal longer than 30 s in the read itself, at the moment the daemon goes, could be cut. Codex
  asks for another renewal in the read only when the one at start-up did not succeed (read). Accepted, not fixed.
- **Both:** a read whose renewal starts after the 3 minutes' close can be cut by Codex's own 45 s. Not ours to change. Each
  sleep of the computer takes at most 2 s of the 3 minutes (2026-11-30-claude-login-kill-plan.md).

## Constraints

Core untouched: `services/usage.ts` runs in the edge process; none of these files is in `architecture.coreFiles.txt`.
macOS, Linux and Windows. No new setting. Tests use fake engines only. No log, state or test holds a path under a home.
Cold path measured before and after with a fake app-server that answers at once (time from call to answer, starts a read,
process lifetime, memory of one read), 30 reads a pass, three passes of each tree in turn. Linux arm64 container: median
1.7, 2.0, 1.7 ms before and 1.5, 1.7, 1.5 ms after; the tie's watcher is gone. Windows 11 arm64 VM: median of 90 reads
135.5 ms before and 257.5 ms after (a second set, the Mac under other load: 110 and 223 ms), so the small Node adds about
113 to 122 ms a read, and 39 MB while a reader lives; accepted by harness-pm. macOS: not measured. Not measured with a real
Codex on Windows, nor whether the account picker shows its numbers later there.

## Tests that must fail first

- `engineProcess.spec.ts` (real fake programs): the starter SIGKILLed, its group SIGINTed, SIGHUPed: the engine goes on
  and records no signal; its input is open until closed; its exit code is `ended`; missing file and missing interpreter
  throw `ENOENT`; `spawn` refused later ends in `ended: null`, never an unhandled error; two starters do not share a
  process. Windows: `*.windows.real.spec.ts` on CI's Windows job, the same plus: the engine's stdio passes through, its
  code comes back, and the starter ending leaves the engine running.
- `codexRateLimits.spec.ts`, rewritten around a fake app-server that records signals: none on a completed read, at 10 s,
  after a late answer, when the process ends; the input is open until the answer and closed after it, at refusal, at 3
  minutes; late at 10 s; the late answer reaches a caller that joined; two callers one process; after the answer a second
  call within 60 s starts nothing; a reader left counts toward the 8, and past them a new home answers `busy`; a left reader
  that ends frees its place; a home whose reader answered may start one more while it lingers, never a third; a joined
  overdue reader answers `late` at once; nothing ever writes to the child after its end. The old "kills a hung server and its process
  group" test becomes "leaves it and says so".
- `codexRateLimits.tied.spec.ts` becomes its opposite: the daemon's SIGKILL leaves the engine its end of input, and it
  goes by itself.
- `usage.spec.ts`: late and busy messages; not kept; the late answer kept and shown; the older client's shape.
- e2e: `hungCodex.ts` and its tests (the hung read's process group: the tie's watcher is gone from it) adjusted to what
  now remains; the worker's reaper still finds it. A hung fake read is left with `[usage]` in the log.

## Design (docs/feature-design-rules.md)

Stores and syncs nothing. 1 growth: two readers a home, in memory; with 8 left none starts; readers already running can
still become left. 2 concurrency: one map by home in one process. 3 read cost: unchanged. 4 scale: the picker's 8 homes
start 8 readers at once as today; they now live 5 s each, 177 MB together at the peak against 93 MB for one (measured above). 5 compatibility: section 3. 6 none. 7 no path or account in a log. 8 runs
as the person's own account, as now. 9 section 2. 10 section 2 and "Old Codex and Windows".

## Left to the builder

The helpers' names; where `startable` lives; how `settled` is carried; the exact 10 s / 30 s accounting in code.
