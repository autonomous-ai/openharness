# Login-shell probes: a hard deadline that ends the whole process group (#5677)

## The problem

The daemon asks the person's login or interactive shell a question in four places: where tmux, Zellij or kitty
lives (`cli/src/lib/tmuxOnPath.ts`, `probe`), the interactive PATH (`cli/src/lib/engineBin.ts`,
`warmInteractivePath`), the login environment (`cli/src/lib/loginShellEnv.ts`, `capture`, which
`cli/src/cable/hosts/codexQueue.ts` reads through `warmLoginShellEnvironment`) and the engine probes of a create or
restart (`cli/src/lib/engineLaunch.ts`: is the engine installed, its output, its flags).

- `tmuxOnPath.probe` relies only on `execFile`'s 5 s timeout. That sends SIGTERM to the shell alone and waits for it to
  exit. An interactive bash ignores SIGTERM, so the probe, and the first send to a Zellij or kitty agent that waits on
  it, can hang with no bound.
- `engineLaunch`'s probes had the same `execFile` timeout, and held the create or restart that asked.
- `engineBin` and `loginShellEnv` already bound the wait: each has its own 5 s timer that answers without waiting for
  the shell. But each kills only the shell, so whatever the rc files started in its group (an agent, a prompt helper)
  stays behind on the person's computer. Each is also its own copy of the same loop.

## What a person sees

A send to a Zellij or kitty agent ends in an answer or an error within the bound. The bound stays 5 s, as today. A
slow but healthy login shell that answers within it is found as before. A shell that does not answer is ended, with
everything it started in its group, and the probe answers "not found" as a missing binary does.

## The design

- **One bounded runner**, `cli/src/lib/askShell.ts`. It lives outside `src/core`, but the core's process loads it
  through the libs that call it, so it is a line of `cli/src/architecture.coreFiles.txt`: a session's create or restart
  waits on the engine probes. It starts the shell as the leader of its own process group, with stdin closed, collects
  stdout up to a byte cap, and at the deadline sends SIGKILL to the whole group and answers at once, without waiting
  for the pipes.
- **The four probes move to it**, so there is one way to ask a shell a question. Their deadlines, byte caps and
  outcomes stay as they are.
- **Each cut is seen, with no path, command or id.** The tmux probe, which logged nothing, logs its cut:
  `[tmux] login shell probe cut at 5000 ms`. `engineBin` and `loginShellEnv` keep their failure codes
  (`ENGINE_PATH_TIMEOUT`, `LOGIN_SHELL_TIMEOUT`). `engineLaunch`'s availability probe reports a cut in its
  `unverified` detail, as before (`Interactive shell tool probe timed out after 5 seconds.`); its output and flag
  probes answer null and `unknown`, as before.
- **Windows:** none of these probes asks a shell there (no POSIX login shell; each is guarded): `engineLaunch`'s
  output probe runs the engine's own program, bounded by `execFile`'s timeout. The runner kills only the child where
  there are no process groups.

## Approaches

- **Chosen: one runner, every probe moved to it.** It fixes the hang and the leftover group at the cause, and
  replaces two hand-rolled copies.
- **Fix `tmuxOnPath.probe` alone with its own timer:** another copy of the same loop, and the leftover groups stay.
- **Change `execFile`'s kill signal to SIGKILL:** it ends the shell but not what it started, and still waits on the
  callback after the kill.

## Platforms

macOS and Linux, where the probes run a POSIX shell. Windows: unchanged; the probes do not run there.

## Every case of the same cause

The pull request lists every `execFile` and `spawn` call site in `cli/src/lib` and `cli/src/cable/hosts`, with a verdict
for each: a login or interactive shell (moved to the runner), or a well-behaved binary with its own bound (left).
