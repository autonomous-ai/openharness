# The PTY host's Windows tests do not wait on PowerShell's start (#5534)

**Item:** [#5534](https://github.com/autonomous-ai/openharness/issues/5534), approved by the PM with these terms:
- If the cause is in the PTY host, the fix ships in the next CLI.
- Any host change comes with its first-output time on Windows, before and after.
- Each test waits on the output, with a bound and never a sleep.
- The proof is 30 runs in a row under load, with the slowest time.

**Platforms:** Windows. Nothing changes on macOS or Linux.

## What happened

CI job `windows-pty` (x64), run [49584007277](https://github.com/autonomous-ai/openharness/actions/runs/49584007277)
attempt 1 (job 152683558287), on PR #5530, failed 14 of 302 tests: every test in `pane::windows_tests` and
`panes::windows_tests` that starts `powershell.exe`. They failed at `pane.rs:1926` and `pane.rs:1946` (`wait_text`,
`until`) and at `panes.rs:1797` (`until`), each after its 20 s bound.

## Cause

**PowerShell 5.1 did not run its script.** The PTY host showed the child's output correctly.
- **Four of the 14 never read the screen.** These wait for PowerShell to start a descendant: `job_pids_lists_…`,
  `a_dead_panes_leftovers_…`, `an_engine_that_exits_hands_…` and `the_close_after_an_exit_…`. Their own job object
  lists the descendant once it exists, and it never appeared. The host has no part in whether PowerShell runs
  `Start-Process`.
- **The PowerShell processes existed.** `job::tests::job_lists_children_and_terminates_tree` passed. It only needs a
  `powershell` process in the job, not its script.
- **`cmd.exe` in a pane worked in the same minute.** `output_reaches_the_grid_and_the_exit_status_is_reported` passed
  at 16:07:57. The failures ran from 16:07:45 to 16:08:49, so no PowerShell instance got through its script for about
  80 s.
- **The runner was slow throughout.** The build took 1m50s against 1m04s on a passing run of #5532 (job
  152689186748). The launcher tests took 20 s against 3.5 s, and the whole suite 105 s against 18 s.
- **These tests use the inbox console.** The unit-test exe has no `conpty.dll` beside it, and `LoadLibraryExW` reads
  only the exe's folder. The bundled OpenConsole is therefore not involved.
- **It was seen before.** `an_engine_that_exits_hands_its_pane_to_the_shell_given_with_its_status` already moved its
  engine to `cmd.exe`, because "two PowerShell starts passed the 20 s wait once under the whole suite's load"
  (`panes.rs`).
- **It is rare.** It appears once in the CI runs since 2026-12-11; the other `windows-pty` failure in that span was a
  setup error.

Why PowerShell stalled can't be seen from the log. Possible causes are a cold .NET Framework start on a fresh runner,
script scanning by Defender (AMSI) under load, or both. Either way it happened inside `powershell.exe`, which these
tests use as a convenient child, and it does not concern the host.

**For a person:** no Harness change makes a pane blank here. A PowerShell that takes long to start looks the same in
any terminal. Nothing ships in the CLI.

## Goals

- The PTY host's Windows unit tests pass whatever PowerShell's start costs on the runner.
- A test that times out says what the child did: alive or not, and how many bytes reached the pane.

**Non-goals:**
- No change to the host (`pane.rs` and `panes.rs` outside their test modules, the vendored ConPTY code), so there are
  no host first-output numbers.
- No longer bounds and no retries.

**Anti-goal:** a test that passes by waiting longer.

## Approaches

1. **Chosen: children that start in milliseconds.** Each test whose subject isn't PowerShell starts `cmd.exe`
   instead. It is signed, on every Windows, and has no .NET start and no script scan.
   - Read: `set /p`.
   - Sleep: `ping -n N 127.0.0.1 >nul`, or `set /p` where the test asserts the job holds the child alone.
   - Flood: `for /l %i in () do @echo …`.
   - Descendant outside the console: `start "" /min …`.
   - Same-console descendant: `start /b …`.

   The 20 s bounds stay.
2. **Warm PowerShell once before the tests.** Rejected: the stall lasted about 80 s across many new instances, so one
   warm start does not cover a slow runner.
3. **Raise the bounds.** Rejected: it hides the dependency (the anti-goal), and nobody can say how long is long
   enough.

## Design

- **The helpers move to `cmd.exe`.** `pane.rs` `windows_tests` swaps its `powershell(script)` helper for `cmd(script)`
  (`cmd.exe /d /v:on /c <script>`). `panes.rs` `windows_tests` does the same in `create`. Each test keeps its subject
  and its assertions; only the child's script changes.
- **PowerShell stays where it is the subject.** In `an_engine_that_exits_hands_its_pane_to_the_shell_given…`, the
  shell handed the pane is a command the test names, and it becomes `cmd.exe` too. The test checks the hand-off, not
  PowerShell, so no test still needs PowerShell. If the build shows one does, it keeps PowerShell and the PR says why.
- **A timeout says what the child did.** `wait_text` and `until` add, in their message, whether the root pid is alive
  and the pane's output sequence number (0 = nothing arrived). This is test code only.
- **Red first.** On a Windows machine:
  - Run the unchanged `windows_tests` under load with `COMPlus_ZapDisable=1` in the test process's environment. The
    pane's children inherit it, and PowerShell 5.1 then JITs everything, as on a runner with no native images.
  - Load is one CPU burner per logical core at normal priority.
  - Expected: PowerShell tests fail with the same blank pane or missing descendant. The same run after the change
    passes.
  - If it doesn't turn red, the PR says so and gives the probe numbers below instead.
- **Numbers (test children, not the host):** the first-output time of `powershell.exe -Command 'ready'` and
  `cmd.exe /c echo ready` in a real pane, min, median, p95 and max over 30 spawns, idle and under load. The probe is a
  throwaway that is never committed.
- **Proof:** the 15 Windows tests (`cargo test --lib windows_tests`) pass 30 times in a row under that load, with the
  slowest run's time.
- **The flaky record:** if `docs/validation-and-release.md` gains a record for these tests before the merge, the PR
  removes it. Today there is none.

## Left to the builder

- Each test's exact `cmd` script. Every test is read again on Windows to check that it still proves its subject:
  CTRL_CLOSE_EVENT, a descendant outside the console, the backed-up output and the job's members.
- Whether `start "" /min` gives a descendant outside the console on the runner (it has a desktop session). If not,
  that test alone keeps a PowerShell child, and the PR says why.

## Open

- **The Windows machine.** The Dell's Smart App Control (on, and not ours to change) blocks every fresh build of
  `harness_pty`'s test exe and, in release mode, cargo's build scripts too (os error 4551). The red run, the probe and
  the 30 runs need a Windows machine that runs an unsigned local build.
