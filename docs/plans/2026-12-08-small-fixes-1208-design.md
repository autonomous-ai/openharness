# Small fixes 2026-12-08: four flaky tests at their cause, an app_unread bound, the 0.7.24 fixture

Issue: #4810. One pull request, five independent fixes.

## Intent

Four tests fail on CI or on a busy Mac for reasons that are not the change under test, so pull requests with no
related change go red and reruns hide real failures. Each is fixed at its cause. One frame the daemon parses from the
desktop window has no bound on its size, and one fixture folder carries the wrong CLI version.

## Goals

- Each flaky test passes for the right reason on a busy machine, with no longer timeout, sleep or retry.
- `app_unread` is bounded where the daemon parses it: number of rows and length of each row's text.
- The Codex hook fixture set that first shipped in CLI 0.7.24 is named `0.7.24`.

## Non-goals and anti-goals

- No new feature, field or option. `app_unread` gets limits only.
- No timeout raised, no retry added, no test skipped.
- The run-eval holdout and flow-lead full passes (6-23 s against limits of 120-240 s set for busy machines) and the
  "turn 2 killed at its timeout" test (46 s of real waiting against 90 s) are not flaky today and stay as they are.
- No release.

## Constraints

- Every behavior fix: a failing test first, then the fix (red commit, then green commit). A change with no behavior
  change (a test restructure, a rename) is one commit, with before/after evidence where it is about time.
- `app_unread` is parsed in `cli/src/localWsServer.ts`, which the daemon core (`cli/src/core/main.ts`) loads: run
  `npm run test:core` (cli) and paste its receipt in the PR body before the push.
- Platforms: Windows (fix 1), Linux/macOS/Windows (fix 2, test only), macOS/Linux (fix 3, evals), all (fix 4, 5).

## The fixes

### 1. Windows `ps`: a starting process is reported with its image name as its command line

Cause (product): `pty/src/ps.rs` `Reader::row()` sets the row's start marker from the creation time, then reads the
command line; when the read fails or the process's parameters are still empty (a process the loader has not yet set
up), `args` and `native_argv` keep the image name (`"PING.EXE"`) while the row looks fully identified. Every caller can
hit it: the `processes` op, `ps --json`, `ps --json --ancestors`. CI run 47848171962 shows `ancestors()` reading
`["PING.EXE"]` with a valid marker, and a snapshot a moment later reading the full command line.

Fix: a row whose command line cannot be read, or reads empty, carries no `native_argv` (the field is left out of its
JSON) instead of `[image name]`; `args` stays the image name, for display only. The row keeps its start marker and
stays in the table: dropping it (an empty marker, which `cli/src/lib/windows/processTable.ts` `windowsProcessRow`
discards) would also remove, for good, any process whose command line is never readable, and break parent walks
through it. The daemon already reads an absent `nativeArgv` as "argv unknown" (`ProcessRow.nativeArgv` is optional;
`judgeDaemonProcess` answers unknown; the argv matchers fall back to `args`). The row filling moves into a pure function
with no Windows types so the rule is testable on every platform.

The daemon's own workaround for the same cause, `nativeArgv == [executable]` read as unknown in
`cli/src/lib/windows/daemonProcesses.ts` `judgeDaemonProcess`, stays (builder's call): the pty host updates on its own
schedule (`cli/src/lib/windows/ptyUpdate.ts`) and this change keeps the protocol, so a new CLI runs against an older
host that still sends `[executable]`; without the check, an unreadable daemon row would read as "not the daemon" and
`startIfDown` could start a second one. Its comment says so, and that it goes once no supported host predates this fix.

The two Windows integration tests that scan a `ping.exe` right after spawning it
(`a_child_is_listed_under_this_process_with_its_command_line`,
`ancestors_are_a_process_and_its_parents_nearest_first`) wait for the child's first stdout byte before scanning, as
`pty/src/open_files.rs`'s `ping()` already does: an event, not a sleep. The helper is shared rather than copied.

Red test: the pure row function given a creation time and no readable (or an empty) command line returns a row with
its marker and no `native_argv` (today: `[image name]`). Runs on every CI.

### 2. pty stream test: output that arrives before its ack is thrown away

Cause (test only): for Input and Paste the host writes to the pane and only then queues the ack
(`pty/src/stream.rs`), so the child's echo can be queued first. `pty/tests/stream.rs` `next_reply` skips output frames
until a reply, so it eats `pasted-xyz`, and `read_until` then waits on a child that has nothing more to say. The input
step has the same race but ignores what it reads, so it only stalls. The product does not lose anything: the CLI client
delivers every output frame whatever its order against acks. Seen on Linux (PR #4776, run 47791971946); not OS
specific.

Fix: a test helper that reads frames until it has both the ack of the given kind and output matching a predicate, used
by the input and paste steps; `next_reply` and `read_until` take `impl Read` so the helper is testable on bytes.

Red test: an in-memory stream holding an output frame (`pasted-xyz`) followed by the paste's ack; the helper must
return both. With the helper's body as today's two steps it returns empty text every run.

### 3. dial-skill evals: spawn-heavy tests against fixed limits

Cause: each test starts far more real processes than its assertions need, so its time scales with machine load.

- `cli/evals/dial-skill/run-eval.spec.ts`, "probes each claude condition once before any case and records counts only
  in probes.jsonl": 24 cases (2 cases x 3 conditions x 2 reps x 2 agents) plus 3 probes, well over 100 processes,
  8.8 s at load 5, past 30 s at load 18+. Fix: `--agents claude` and no `--reps 2`, 6 cases; every assertion stays (two
  cases per condition still prove "probed once, before any case"; the oracle is covered by "probes nothing for the
  stand-ins"). Measured 4.4-4.9 s at the same load.
- `cli/evals/dial-skill/checks.stops.spec.ts`, the four `describe('the check')` tests that call the full `run()`: 7
  passes each (control, then six stops), about 24 stand-in runs per test, 7.7-13.8 s at load 5 against 60 s. They
  assert how `run()` combines results (control first, each stop once, the claims, the output lines), which needs no
  real pass; each stop's behavior is already tested one pass per test. Fix: `checks/stops.ts` `run()` (and
  `firstLoss`) take the control and stop steps as an argument defaulting to the real ones; the four tests drive it
  in-process with fake steps, keeping their assertions; the process-count assertions they carried move to the existing
  one-pass no-fault test. The two real-`run()` tests that end early stay, so the real defaults are still exercised.

No behavior change, so no red test: one commit each, with before/after times in the PR body. For the stops refactor,
the new in-process tests are shown to catch a deliberately broken combination (then restored) before the commit.

### 4. `app_unread`: a bound on rows and text

Today `cli/src/localWsServer.ts` keeps every row the window sends and each row's whole text; only the 512 KiB frame
limit bounds it. The desktop sends at most the dial's eight rows (`desktop/lib/state/app_state.dart`
`_announceUnreadToDial`), and the dial shows at most 239 bytes of a row's text.

Fix: at parse, keep the first 8 valid rows (the window's own ceiling, as `appSwarmsFrom` keeps 24 swarms) and cut each
row's text to 4,096 characters on a whole character (never half a surrogate pair). 4,096 is far past what any drawer
row shows, so the row's words on the dial and its read matching do not change; the masking of secrets in the devices
process (`cableHost.ts`) still runs on everything shown.

Red tests (`cli/src/localWsServer.spec.ts`): a frame with 9 rows reaches `onAppUnread` with 8; a row with 5,000
characters of text arrives with 4,096, an astral character at the cut is kept whole or dropped, never split.

### 5. Codex hook fixture renamed 0.7.23 to 0.7.24

`cli/src/deviceClaude/__fixtures__/codex-hooks/0.7.23` holds the onFailure-free hooks, which first shipped in CLI
0.7.24 (0.7.23 predates #4782). `git mv` to `0.7.24`; the test reads every set in the folder and names none. No
behavior change: one commit.

## Approaches considered

- Flakes: longer timeouts or retries (rejected by the issue and AGENTS.md); fix the cause per test (chosen).
- Fix 1: a new "command line unreadable" flag (a new field every reader must learn; rejected); an empty marker, so the
  daemon drops the row (also drops for good every process whose command line is never readable; rejected); leave out
  `native_argv`, which every reader already treats as optional (chosen).
- Fix 3 stops: fewer runs in one test (still 7 passes, still load-bound; rejected); inject the steps (chosen).
- Fix 4: cut text to the dial's 239 bytes in the daemon (the cut lives in the devices code, which the core must not
  load, and it folds whitespace; rejected); a generous plain bound (chosen).

## Left to the builder

Task split and order; the shared ping helper's home; exact test names.
