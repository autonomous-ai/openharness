# Hooks and commands end by themselves (#5784)

## Intent

Node can lock itself up inside `process.exit`: it joins V8's background threads while one of them waits for the main
thread to collect garbage ([nodejs/node#54918](https://github.com/nodejs/node/issues/54918), open). The process has
done its work and printed its output, and never ends; whatever started it (an engine waiting on a hook, an agent
waiting on a command) waits with it. A process that ends by itself, with nothing left to run, does not lock up
(#5775: 24 of 120 from source with `process.exit` under the two V8 switches, 0 of 120 ending by itself). It is rare
unforced, but hooks start very often, so the hooks and the commands run most end by themselves.

## The count (MacbookPro, Friday 18 Dec, Claude Code transcripts, de-duplicated: 122 sessions, 7,995 tool calls, 601 prompts)

| What starts | Starts that day | How it ends today |
| --- | --- | --- |
| `hook/notify.mjs`: every engine hook event, 2+ per tool call, plus prompt, stop and subagent events | about 17,000 | always `process.exit` |
| Agent Messages `hook.mjs` (`engines/kit/messagesHook.ts`): each tool call in a pane whose inbox folder exists | up to about 8,000 | always `process.exit` |
| Harness status line `hook/statusline.mjs`: Claude Code reruns it as a turn updates | not countable from transcripts; likely thousands | always `process.exit` |
| `harness device claude stop/start/asked` (the plugin's hooks) | about 600+ | already ends by itself |
| `harness` commands agents ran (send 175, device 22, close 10, wait 3, delete 3, …) | 230 | ends by itself on success; the shared failure path (`onError` → `exitSaying`) calls `process.exit` |
| People's commands in `cli.ts` (start, stop, update, pairings, devices, link, group, logout, …): 129 places | a handful | `process.exit` |
| The daemon, the core, the services | not counted | unchanged (out of scope) |

Hooks are over 97% of starts.

## Goals

- The three hook scripts, the shared failure path of the commands agents run (`onError`), and `version`, `help` and usage end by
  themselves: the same exit codes, all their output written, no `process.exit`.
- One way to end, the same everywhere in scope: set `process.exitCode`, release what still holds the process (close it,
  or `unref` it where today's exit cut it), and let it end. No backstop timer and no `process.exit` kept beside it.
- A guard spec: `process.exit` is refused in every file of `cli/src` and `cli/hook` except the places listed, each with
  its count; the list can only shrink.
- Hook timings, start to end, before and after, on macOS and the Dell (Windows x64): no slower.
- Before and after counts under the two V8 switches on the Dell, where it was seen.

## Non-goals

- The 129 people's commands in `cli.ts` keep `process.exit` (scope A, leader's decision): listed in the guard.
- The daemon, the core, the services, harnessd's master, the updater, the MCP shim, the launch probes
  (`launchStartup.ts`), the Windows install wrapper (`windowsInstall.ts`), `config/env.ts`: listed in the guard.
- The refused start with a path off this computer: done in #5775/#5787 (this item reuses its end).
- No upstream Node change; no Node version change.

## Anti-goals

- A hook that now waits where it used to be cut: a daemon that takes a request and never answers, or an engine that
  never closes stdin, must not hold the engine longer than today's budget.
- Output cut short, or an exit code that changes (a `null` code read as 0 again, as in #5754).
- A second way to end kept "just in case" (a timer that calls `process.exit`).

## Constraints

- The hook scripts are self-contained (Node built-ins only; `statusline.mjs` and `notify.mjs` are copied beside
  `cli.js`, `hook.mjs` is written by the daemon from `MESSAGES_HOOK_SOURCE`), so they cannot import a shared module: the
  one way is the same rule written in each, and the guard spec holds them to it.
- macOS, Linux and Windows alike (Windows uses named pipes for the hook's route to the daemon; `unref` works on them).
- No fixed sleeps in tests (AGENTS.md 3); the red test fails every time, not one time in hundreds.

## Approaches

1. **Natural end, handles released, guarded (chosen; scope A by the leader).** Each place in scope sets the exit code
   and returns; what still holds the loop is closed or unref'd; a guard spec forbids `process.exit` outside an
   allow-list that only shrinks.
2. **Natural end with a backstop** (an unref'd timer that calls `process.exit` if something still holds): refused by
   the PM ("no second path") and the leader; a forgotten handle is caught by a test instead.
3. **Every place in the CLI (scope B, about 150 places)**: not chosen; the people's commands start a handful of times
   a day, and each would need its handles checked.

## Design

### The one end in the CLI's own code: `lib/processEnd.ts`

`config/loadEnv.ts` already ends a refused start by itself (#5787 `endStart`: exit code set, Node's report of the
throw silenced, the error thrown to the top). It moves to `lib/processEnd.ts` as the one way the CLI's code ends where
it cannot simply return:

- `endHere(code): never` sets `process.exitCode = code`, sets an uncaught-exception capture callback once (it is
  idempotent: a second call must not throw `ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET`), and throws a private `Ended`
  error. Thrown in a module's top level or in a promise chain, it stops what follows; Node routes the uncaught throw or
  the unhandled rejection to the capture callback, and the process ends with the code set once nothing holds it.
- The capture callback drops `Ended` only. Any other error that reaches it is still seen (AGENTS.md 6): its stack on
  stderr, as Node prints it, and exit code 1 (`process.exitCode`, not `process.exit`). *(Builder's call.)*
- `endHere` stops what follows the throw, not other work already running beside it; today `process.exit` cut that too.
  Which callers could have such work, or a handle open, when they fail is settled below (`onError`'s callers). A command
  that runs the core in its own process installs its own `unhandledRejection` handler (`core/main.ts`): the plan checks
  that an `Ended` there is not reported as a fault. *(Builder's call.)*
- `loadEnvAtStart` uses it (its `endStart` goes).
- `onError` (`lib/commandFailure.ts`): says why as today, lets go of the pid file if it is this process's, then
  `endHere(code)`. An `Ended` that reaches it (a `usage()` inside a command's promise) passes through unsaid.
- `exitSaying` (`lib/daemonState.ts`) splits: saying (the trust-file line or the fault, and the pid file) stays shared;
  `failForegroundStart` (the daemon's start and the core, out of scope) keeps its `process.exit` after it, listed in
  the guard.
- `usage(exitCode)`, `harness help agents`, `--help`/`-h`/`help`, `version`/`--version`/`-v` in `cli.ts`: print, then
  `endHere(code)`.

### `onError`'s callers (leader's decision: (b))

`onError` ends the failure of about 60 commands, people's commands among them (stop, logout, pair, link, group,
devices, remote-password, update, …) and long-running ones (`wait`, `watch`, `tui`, `mcp`, `browser`,
`shell-launch`, `connections`). Today `process.exit` cuts whatever a failing command still holds (a socket, a timer, a
readline prompt, a child); ending by itself, such a command would wait on it, with no backstop. So:

- The commands agents run (send, ps, show, wait, watch, whoami, close, delete, reply, tell, route, resume, keys,
  settings, device, mcp) fail through `onError`, which ends by itself; each is read for what it can still hold when it
  fails, released where it can, and tested in process under `STUCK_EXIT`.
- The people's commands, out of scope with their 129 other places, fail through a function of their own that keeps
  `process.exit` (in `commandFailure.ts`, beside `onError`, saying the same), a row in the guard's list.
- Not chosen: (a) every caller through the one `onError`, which is scope B by another road, and a people's command
  missed there would now hang where it ended.

### The hook scripts: the same rule, written in each

- **`notify.mjs`**: `main()`'s `finally` sets the exit code (0) and writes `{}` for the engines that read stdout
  (cursor, hermes, agy, copilot), and returns. What holds it today:
  - `readStdin`'s 1 s safety timer is cleared on `end`; on the timeout, stdin is released (destroyed), so an engine
    that never closes it no longer holds the hook (today's exit cut it).
  - `postObserved` ("written, never waited on"): once the request is written, its socket is unref'd, so a daemon that
    never answers does not hold the hook, as today's exit cut it, and the request already written still reaches it.
  - `post()`'s `giveUp` paths already destroy the request; the child processes it runs (`execFile` with the hook's
    budget) are awaited today.
  - Any other handle found by the red tests is released the same way.
- **`statusline.mjs`**: the person's own command's exit code becomes the exit code (`code ?? (signal ? 1 : 0)`), and a
  spawn error is 1, through `process.exitCode`; no own command, or a refused shell, returns with 0; `readInput`
  already clears its timer and destroys stdin.
- **Agent Messages `hook.mjs` (`MESSAGES_HOOK_SOURCE`)**: `finally` sets 0 and returns. `readInput` releases stdin on
  its 1 s timeout and past `MAX_INPUT`. The output's write callback stays (output whole before the end).

### Guard spec

A spec reads every `.ts`, `.mjs` and `.cjs` file under `cli/src` and `cli/hook` (specs, `__fixtures__` and `testing/`
helpers aside) and counts `process.exit(` in each; `MESSAGES_HOOK_SOURCE` and other script sources inside a `.ts`
count as that file. The allow-list is a table in the spec: file → count, each row with its reason (people's commands,
daemon, core, services, harnessd, updater, MCP shim, launch probes, Windows install wrapper, `config/env.ts`,
`failForegroundStart`). A file missing from the table with a call fails; a count above its row fails; a count below its
row fails too, asking for the row to be lowered, so the list only shrinks. The three hook scripts, `commandFailure.ts`,
`processEnd.ts` and `loadEnv.ts` have no row.

### The lean entries' first imports (asked on the issue, from Builder07's review of #5787)

A spec holds the static imports of each lean entry to an exact list, in order (`leanEntry.ts`: `./lib/connectWait.js`,
`node:url`, `./config/localPath.js`; `leanCoreEntry.ts`: `./lib/connectWait.js`, `./harnessd/protocol.js`,
`./config/localPath.js`): nothing that could hold a refused start open loads before its refusal. A new static import fails it, with a message saying why.

### Tests that fail first

Each runs the real script or command in a child with the `STUCK_EXIT` preload (#5787, `lib/windows/__fixtures__/stuckExit.ts`:
`process.exit` never returns), so today's code hangs every time; each asserts the exit code, stdout and stderr exactly,
under a bound the child would only reach by hanging:

- `notify.mjs`: a Claude event and a Cursor event (`{}` on stdout) against a local stand-in daemon that answers; one
  whose stand-in takes the observed request and never answers (ends within the hook's budget); one whose stdin never
  closes (ends after the 1 s wait).
- `statusline.mjs`: no own command (0); an own command that prints and exits 3 (its output, 3); one killed by a
  signal (1).
- Agent Messages `hook.mjs`: a waiting message (its JSON whole, 0); none (nothing, 0); stdin never closed (0, after
  the wait).
- `harness version`, `--help`, `help agents`, an unknown command (usage, 1), and a command failing through `onError`,
  from the sources: the same code and output as today.
- `processEnd.ts`: `endHere` twice in one process does not throw the capture error; `onError` given an `Ended` says
  nothing.
- The guard spec and the lean-entry imports spec.

### Measures

No new path, so no new measure (AGENTS.md 8). The timings below are evidence for the PR, not telemetry.

### Timings and counts (evidence in the PR)

- Start to end, before and after, 100 runs each, p50/p90/max: `notify.mjs` (Claude PreToolUse against a stand-in
  daemon), `statusline.mjs` (with a one-line own command), Agent Messages `hook.mjs` (one message), `harness version`
  (built `cli.js`): on the MacbookPro and on the Dell.
- Pass for timings *(builder's call)*: after's p50 and p90 each within the larger of 10% or 5 ms of before's, measured
  back to back on the same machine with nothing of the builder's running beside it; a slower result blocks the PR until
  explained and named in its body.
- Under `--stress-concurrent-allocation --no-incremental-marking` on the Dell, before and after, 200 starts each of the
  built CLI's `harness version` and of `notify.mjs`: hangs out of starts (#5775's 4 of 48 is the reference). Pass: 0
  after; before is reported as it comes (a 0 before means the STUCK_EXIT tests carry the red, and the PR says so).

## Every computer (AGENTS.md 14)

The same scripts and the same CLI run on macOS, Linux and Windows, and a command sent to another computer runs this
same CLI there; nothing differs by computer. The Dell (Windows x64) is where it was seen and where the counts run.

## Upstream

The PM asked to drop the workaround in its own PR once nodejs/node#54918 is fixed. Ending by itself is how a process
should end anyway, so the code stays; what that PR could drop is the guard spec's refusal, which the leader decides
then. The issue is watched: its state is checked when the PR is opened and named in the PR body.

## Left to the builder

- Which handles `notify.mjs` still holds beyond the ones named, found by the red tests.
- The shape of the stand-in daemon in the tests (an HTTP server on a free port, or the pipe route on Windows).
