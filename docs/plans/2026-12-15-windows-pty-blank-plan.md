# The PTY host's Windows tests do not wait on PowerShell's start: implementation plan (#5534)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The 15 tests in `pane::windows_tests` and `panes::windows_tests` start `cmd.exe` children instead of
`powershell.exe`, and a timeout says what the child did.

**Architecture:** Test code only, in the two `#[cfg(all(test, windows))]` modules. The host, the vendored ConPTY code
and every other test stay as they are. Each test keeps its subject and its assertions; only the child's script
changes, plus what a timeout's message says.

**Tech Stack:** Rust (`pty/`), `cmd.exe`, cargo test on Windows (x64).

**Spec:** `docs/plans/2026-12-15-windows-pty-blank-design.md`

## Global Constraints

- **No `"` inside a `cmd` script.** `escape_args: true` quotes the argv by the C runtime's rules, and `cmd /c`
  doesn't read `\"`. Write `start /min …`, never `start "" …`.
- **Every child is `cmd.exe /d /v:on /c <script>`.** `/d`: no AutoRun. `/v:on`: `!x!` for `write_reaches_the_child`.
  The one exception is the hand-off shell, `cmd.exe /d /k …`.
- **A child waits with `set /p x=`** (no process of its own) wherever the test asserts the job holds the child alone.
  Otherwise it waits with `ping -n 60 127.0.0.1 >nul`.
- **The bounds stay as they are** (20 s, the graces and the kill limits). No new sleep and no retry.
- **No change outside the two test modules,** apart from the spec and this plan.

## Review Focus

1. **A `cmd` descendant "outside the console"** (`start /min`) must really get a console of its own on the runner,
   not the pane's, or `kill_terminates_a_descendant_outside_the_console_after_the_grace` proves nothing. Task 2 Step 3
   checks it.
2. **A flood from `cmd` must still back the pipes up while the screen lock is held for 3 s**
   (`a_kill_after_the_output_backed_up_does_not_deadlock`). Task 4's Windows run shows the kill still waits on that
   flood: it takes ≥ 450 ms.
3. **A respawned child's first line must still start on a cleared screen** after a first child that ended mid-line.
   That needs `set /p =… <nul`, which prints without a line break.
4. **`job_pids` with ≥ 3 members** needs a grandchild: `start /b cmd /c ping …`, not `start /b ping …`.
5. **A timeout's message must not hang**: reading `alive` and the screen takes no lock that the stalled path
   holds. `capture` takes the screen lock, which is free in every test except `a_kill_after…`, and that test never
   times out while holding it.

---

### Task 1: The red run, on the base, through Builder03

**Files:**
- Create (scratchpad only, never committed): `5534-run.ps1`

**Interfaces:**
- Produces: `5534-run.ps1 -Src <folder> -Runs <n> [-Zap] [-Load]`. It prints one line per run,
  `RUN <i> <pass|FAIL> <seconds>`, and at the end `SUMMARY runs=<n> fails=<k> slowest=<s>`.

- [ ] **Step 1: Write `5534-run.ps1`.**
  - Build once: `cargo test --locked --lib --no-run`, with `CARGO_TARGET_DIR` inside `$Src`.
  - `-Load`: start one hidden `cmd /d /c "for /l %i in () do @rem"` per logical core and kill them at the end.
  - `-Zap`: set `COMPlus_ZapDisable=1` for the test process only.
  - Then run `cargo test --locked --lib windows_tests` `$Runs` times and time each run.
  - It touches nothing outside `$Src`, and removes nothing.
- [ ] **Step 2: Send it to Leader01 for Builder03, with these steps:**
  1. Build the source zip: `git archive -o 5534-base.zip 9e8d12bbfa pty term tui/vendor/alacritty_terminal tui/vendor/vte`.
  2. Copy the zip to a new throwaway folder on the VM and unzip it there.
  3. Run `5534-run.ps1 -Src <folder> -Runs 5 -Zap -Load`.
  4. Send back the output lines and the failing tests' panic lines.
  5. Remove the folder.

  Expected: at least one `FAIL`, in tests that start PowerShell (a blank pane or a missing descendant).
- [ ] **Step 3: Record the result in the state file.** If no run fails, the PR says so and leans on the probe
  (Task 4), as the spec allows.

### Task 2: `pane::windows_tests` start `cmd.exe`

**Files:**
- Modify: `pty/src/pane.rs` (`mod windows_tests` only)

**Interfaces:**
- Produces: `fn cmd(script: &str) -> PaneSpec`, which is `spec(&["cmd.exe", "/d", "/v:on", "/c", script])`.
  It replaces `fn powershell`.

- [ ] **Step 1: Swap the helper.** `powershell(…)` becomes `cmd(…)`, and `DETACHED` becomes
  `start /min ping -n 60 127.0.0.1 >nul& echo ready& set /p x=`. Its doc says that `start /min` gives the descendant a
  console of its own.
- [ ] **Step 2: Each test's script:**

  | Test | Script |
  | --- | --- |
  | `write_reaches_the_child` | `set /p x=prompt& echo got:!x!& set /p y=` |
  | `kill_closes_the_console_…` | `echo ready& set /p x=` (the job holds the child alone) |
  | `kill_terminates_…`, `dropping_a_pane_…`, `a_respawned_child_gets_a_job_…` | `DETACHED` |
  | `a_respawned_child_starts_on_a_cleared_screen…`, first child | `set /p =first-run PS^> <nul` |
  | `a_respawned_child_starts_on_a_cleared_screen…`, second child | `echo second-run& set /p x=` |
  | `kill_and_drop_do_not_wait_on_a_flooding_child` | `for /l %i in () do @echo ` + `x` × 200 |
  | `the_close_after_an_exit_…` | `start /b cmd /d /c for /l %i in () do @echo ` + `z` × 200 + `& set /p x=` |
  | `a_kill_after_the_output_backed_up_…` | `for /l %i in () do @echo ` + `y` × 200 |

  The `z` flood's inner `for` runs in the descendant `cmd`; the parent waits on `set /p`. If cmd reads the `&` as
  part of the inner command, the descendant becomes `start /b cmd /d /c "…"`: that is the one place a `"` is needed,
  so build that argv without `escape_args` quoting it. Choose whichever passes on Windows, and say which in a comment.
- [ ] **Step 3: Check that the descendant is outside the console.** In
  `kill_terminates_a_descendant_outside_the_console_after_the_grace`, keep the assertion that the kill waited out the
  grace (≥ 450 ms). A descendant on the pane's console would get CTRL_CLOSE_EVENT and end early, and the assertion
  would fail. That assertion is the check.
- [ ] **Step 4: A timeout says what the child did.**
  - `wait_text`'s panic becomes `no {needle:?} in {text:?} (child alive: {alive})`, with `alive` from
    `pane.root_pid().is_some_and(alive)`. It gives no output count, because ConPTY's own first frame counts as
    output; the screen shows what the child drew.
  - `descendants` says `no descendant in the job (child alive: {alive}, screen: {text:?})`.
- [ ] **Step 5: Typecheck where possible.** Run
  `rustup target add x86_64-pc-windows-msvc && cargo check --locked --tests --target x86_64-pc-windows-msvc --manifest-path pty/Cargo.toml`
  on the Mac. If a dependency needs the MSVC toolchain to check, say so and leave it to Task 4's Windows build.
- [ ] **Step 6: Commit** `pty: pane's Windows tests start cmd.exe, not PowerShell, and a timeout says what the child did (#5534)`.

### Task 3: `panes::windows_tests` start `cmd.exe`

**Files:**
- Modify: `pty/src/panes.rs` (`mod windows_tests` only)

**Interfaces:**
- Consumes: the scripts and constraints of Task 2.
- Produces: `create(panes, script, hold)` starts `["cmd.exe", "/d", "/v:on", "/c", script]`.
  `fn wait_on(panes: &Panes, pane: &str, what: &str, f: impl FnMut() -> bool)` is `until` with the timeout message
  `timed out: {what} (child alive: {alive}, screen: {text:?})`. `alive` is the inventory's `rootPid` read by `alive`
  (false when there is none), and `text` is `capture`. It is used for every wait on a live pane; `until` stays for
  the rest.

- [ ] **Step 1: Each test's script:**

  | Test | Script |
  | --- | --- |
  | `job_pids_lists_…` | `start /b cmd /d /c ping -n 60 127.0.0.1 >nul& echo ready& set /p x=`: ≥ 3 pids (cmd, cmd, ping). The `args` assertion looks for `set /p x=` instead of `Start-Sleep 60`. |
  | `kill_answers_at_once_…` | `start /min ping -n 60 127.0.0.1 >nul& echo ready& set /p x=` |
  | `dead_pane_with_a_leftover` | `start /min ping -n 60 127.0.0.1 >nul& echo ready& set /p x=& exit 5`. Once the descendant is found, the test writes `\r` (op `write`, base64) to end the child. |
  | `respawn_kills_a_running_child_…` | `echo one& set /p x=` (`old == [root]`) |
  | `an_engine_that_exits_hands_…` | afterExit: `["cmd.exe", "/d", "/k", "echo after %HARNESS_ENGINE_COMMAND% %HARNESS_ENGINE_EXIT%"]`. The assertion becomes `st["command"][0] == "cmd.exe"`, and `exit 3\r` still ends it with 3. The comment about two PowerShell starts passing the 20 s goes. |

  `dead_pane_with_a_leftover`'s `Start-Sleep 2` was a timed step. The written `\r` replaces it, so the child's exit
  waits on the test, not on a clock.
- [ ] **Step 2: Waits on a live pane use `wait_on`:** "ready", "one", "next", "the hand-off", "the descendant" and
  "the child and its descendants".
- [ ] **Step 3: Typecheck as in Task 2 Step 5.**
- [ ] **Step 4: Commit** `pty: panes' Windows tests start cmd.exe, not PowerShell, and a timeout says what the child did (#5534)`.

### Task 4: Green, numbers and the PR

**Files:**
- Create (scratchpad only): `probe5534.rs`, the integration-test probe already written for the Dell. It times the
  first output of `cmd` and of `powershell` in a real pane and prints `PROBE <kind> runs= par= misses= min= median= p95= max= ms`.

- [ ] **Step 1: Send the green run to Leader01 for Builder03.**
  - Zip: `git archive -o 5534-branch.zip <branch head> pty term tui/vendor/alacritty_terminal tui/vendor/vte`, plus
    `probe5534.rs` in `pty/tests/`.
  - Runs, in order:
    1. `5534-run.ps1 -Runs 30 -Zap -Load` (the proof: 30 in a row under load, with the slowest time);
    2. `5534-run.ps1 -Runs 3` (idle);
    3. the probe idle: `PROBE_N=30`, `cargo test --locked --test probe5534 -- --nocapture`;
    4. the probe under load.
  - Then remove the folder.

  Expected: `SUMMARY runs=30 fails=0`. The probe shows `cmd` in milliseconds and `powershell` in seconds.
- [ ] **Step 2: If a run fails,** read its panic line (it now says what the child did), fix the test it names, and
  rerun Step 1 once.
- [ ] **Step 3: Write the PR.**
  - Cause, with the job and its times, from the spec.
  - "Nothing ships in the CLI; no host change."
  - The red run, the 30 runs, and the probe table.
  - The VM and its Windows build, who ran it, and that the throwaway folder was removed.
  - Platforms: Windows. The macOS and Linux suites don't build these modules.
  - CI's `windows-pty` (x64 and arm64) on the head.
- [ ] **Step 4: The flaky record.** If `docs/validation-and-release.md` has a record for these tests by then, remove
  it in this PR.
