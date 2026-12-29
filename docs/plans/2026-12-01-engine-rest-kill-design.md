# The last places where Harness ends a Claude Code or Codex that may be saving the login: design (2b)

Requested and approved by harness-pm, after #4689, #4694, #4692 and #4696. Two pull requests: 2b-1, then 2b-2.

## Intent

Claude Code and Codex renew a login that is due while they run. Four places of Harness still end one with a signal.

**Goal.** No signal of Harness's ends a Claude Code or Codex that may be renewing. What a person sees does not change, but for what is
said here. One that stays is bounded and named.

**Not here.** The other engines' commands ("Left out"). Grok's copied login. Agents' panes. `codex login`. What an engine does of its own.

## What is known

Claude Code 2.1.332 and codex 0.172.0, Linux arm64, Podman, no network, a dummy login, a local stub; runs in brackets, measured twice on
2026-12-01. **No real login has been seen lost by any of this**, and the stub is not the vendor's server. Not measured: macOS, Windows,
other versions, a renewal over 30 s.

Ranked by harm shown times how often it can be met:

1. **One-shots, `claude --print` and `codex exec`** (`lib/oneshot.ts`): the voice router's warm worker, and window names. Ended by SIGKILL of
   the group after the answer, at the budget (12, 45 or 60 s), on abort, and when a warm worker is dropped (10 minutes old, another engine, 5
   minutes after the dial goes); by the tie when their service ends. Both renew at their start, before any prompt; a SIGKILL then
   cuts it, idle or busy. The likely case is the budget: a slow renewal is what makes a one-shot miss it.
2. **The provider move** (`engines/codex/providerMove.ts`): `codex app-server` by SIGTERM when the move is over or failed, `codex debug models`
   by SIGTERM at 30 s; the tie. `initialize` is answered once the renewal at the start is over. In it SIGTERM cuts the renewal, and
   closing the input saves one of 8 s (3 of 3).
3. **`codex queue`** (`cable/hosts/codexQueue.ts`): SIGKILL at 10 s. It renews before it queues. With a renewal of 12 s: killed at 10 s nothing is
   queued (6 of 6); left alone the words are there at 12.1 s and it ends with 0 (3 of 3).
4. **`claude auth login`** (`lib/engineSignIn.ts`): SIGKILL when another sign-in is started and at 15 minutes; the tie. It renews a due login at
   its start: SIGKILL at 1 s of an 8 s renewal cuts it (3 of 3), at 10 s it was saved (3 of 3).

How a one-shot ends by itself:

- **A prompt given, its input closed:** it finishes its turn and saves the renewal. Claude Code 8 and 25 s (6 of 6), Codex 8 s. Claude
  Code ends 14 to 25 ms after its answer, Codex 7 to 12 ms.
- **No prompt, its input closed:** Codex saves 8 s (3 of 3). **Claude Code has about 3.4 s left when closed at its start and about 2 s later on:**
  closed 0.2 s into a renewal it saves one of 1.5 and 3.5 s (6 of 6) and cuts one of 4 and 8 s (6 of 6). Closed 30 s after its start, the
  one of 8 s is saved (3 of 3).
- **A login that becomes due while it waits:** no renewal in 12 minutes (2 each, first measurement only). So a warm worker renews at its
  start or not at all, and one that has waited is safe to close.
- **Its starter gone:** it ends by itself (80 of 80, first measurement only). `codex exec` with stderr a pipe then ends with 101, with stderr dropped as it should.

The move: after a fork `codex app-server` ends 2 to 69 ms after its input closes; with a renewal under way, right after that. Once it has
ended, a second Codex resumes the fork (3 of 3). While it lives, the resume is refused, and nothing of the fork changes (3 of 3).

## Approaches

- **A, chosen: close the input instead of a signal, held open as long as the engine can be renewing.**
- **B: SIGINT to `codex exec`**, its own orderly stop. Still a signal, and not known to keep a renewal.
- **C: longer times before the kill.** Only moves it.
- **#4692's runner** is for commands that take their engine's turn: a voice word must not wait for a plugin command.

## Decided

### 2b-1: one-shots of Claude Code and Codex, and the provider move

- **One-shots, macOS and Linux:** started by `startEngine`, untied, stderr dropped (their failure line has no `stderr=NB`).
- **One-shots, Windows: started as today**, a plain hidden child, and never signalled. So there is no small Node beside a warm worker (40 MB)
  and no slower start. What is left on Windows: its service's end (an update, a restart) still ends it, with Node's job. A warm
  worker renews only at its start, so that is the first seconds of a worker, or a one-shot that is running then. Kept as a limit.
- **Dispose:** no signal. After an answer: its input is closed. Over its budget or aborted: its input is closed, the turn ends and is
  dropped (it is paid for: accepted, small model, short prompt). Dropped warm: its input is closed, but a Claude Code's not before
  it is 30 s old, in awake time (`awakeTimeout`).
- **Bound: while one worker of an engine is abandoned, none of it is started** in that process (over its budget, aborted, or held open to its
  30 s; one that answered, or was dropped warm with its input closed, only when it still runs 10 s later). A start is refused as one that
  cannot start is today: voice goes by name matching, a window keeps its name, the pool backs off. The worker that was ready is still
  handed out, so it is at most two an engine and process for words one after another; words at one moment can each add one. *Left* 60 s after its input was closed: one line
  `[one-shot] claude left running · pid N`, later `[one-shot] claude ended · pid N` (`codex` for Codex). No prompt, path or output.
- **Callers do not change:** the same budgets, errors and fallbacks, at the same times. The six other engines keep the tie and the kill.
- **Move:** both commands on `startEngine`. At the end the input is closed, and the move answers **once the server has ended**, at the
  latest 10 s later, when it fails as a move fails today: the pane must not start while it lives, as its resume would be refused. A
  request that gets no answer fails at 30 s, as today, and the input is closed. `debug models` gives up at 30 s, unsignalled. *Left* as
  above, `[retarget] codex left running · pid N`; with one left a move is refused and the retarget goes on in a plain fork, as today when
  a move fails. On Windows one small Node for a move (85 to 122 ms, gone with it).

### 2b-2: `codex queue` and Claude Code's sign-in

- **Queue:** started by `startEngine`, output dropped, unsignalled. At 10 s the caller has `timeout`, as today: the outcome is **unknown**, and
  the sentence a person sees stays ("… did not answer."): it must never say "not sent". The thread stays `busy` until that process
  has ended, so nothing spoken meanwhile is queued twice or overtakes it. *Left* 60 s after its start
  (`[device] codex queue left running · pid N`); with 4 left every send is `busy`.
- **Sign-in, Claude Code alone:** one that is under 60 s old, or whose sign-in is being taken (`checking`), is not ended: the new one starts
  beside it, and it is ended when neither holds, at most 5 minutes later. Older and not being taken, it is ended as today: it renews
  only at its start, and it would hold its port. It stays tied: on a restart within those 60 s the renewal can be cut. Kept as a limit.

## The small Node on Windows

`startEngine`'s small Node costs 85 to 122 ms a start and 39 to 40 MB while the engine lives (measured on the VM). 2b-1 adds none that
lasts. A native start in `harness-launch` (breakaway and `CREATE_NO_WINDOW` are there) would take that off every place; its own proposal,
with the breakaway work and a pty release. Its cost was not measured.

## Left out, inferred only

Cursor, OpenCode, Pi, Command Code and Kilo one-shots, and `agent models`, `devin models list`, `kilo models`, `opencode models`: ended at
their times. That they renew a login then is inferred; nothing was read or measured, and no change is proposed on an inference.

## Limits kept

Windows: a service's end ends a one-shot. A warm Claude Code whose service goes in its first seconds cuts a renewal over about 3.4 s, by
itself. A renewal over 30 s in a warm Claude Code. A sign-in on a restart. What `codex exec` started for its turn is Codex's and
outlives its budget. A machine whose names do not resolve: the app-server may end later; the move's 10 s covers it.

## Constraints and tests

Core untouched: none of the four files is in `architecture.coreFiles.txt` (looked up); `retarget.ts`, which is, does not change. macOS, Linux,
Windows. No setting. No string names a login file. Fakes only, red first: no signal at each end above; the caller's times; the 30 s of
a warm Claude Code and a sleep in it; one abandoned an engine, the second refused, its place back at its end; the pool's warm, recycle, expiry
and shutdown; a starter that goes; the move's answer only after the server's end, and 10 s; a word spoken twice, the unknown sentence; a
sign-in replaced at 10 s, at 2 minutes and while being taken; Windows' real spec. Numbers before and after: a voice answer (warm, cold), a
move, a queued word (Linux, the Windows VM).

Design (docs/feature-design-rules.md): stores and syncs nothing; the bounds above, in memory.
