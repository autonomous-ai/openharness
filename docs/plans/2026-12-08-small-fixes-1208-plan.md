# Small fixes 2026-12-08: Implementation Plan

> **For agentic workers:** REQUIRED: run this plan with **hn-crew phase 3**, task by task. A task that changes
> behavior is a red commit (the failing test), then the code commit; a task that changes none is one commit. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** four flaky tests fixed at their cause (one of them a Windows product bug in `harness-pty ps`), `app_unread`
bounded where the daemon parses it, and the Codex hook fixture that first shipped in CLI 0.7.24 named `0.7.24`.

**Architecture:** five independent fixes in one pull request (#4810). The `ps` row filling moves into a pure function
in `pty/src/ps.rs` that every OS tests; the Windows scan calls it. The pty stream test gets a helper that reads an ack
and output in either order. Two dial-skill eval specs start fewer real processes (one by its arguments, one by injecting
`run()`'s steps). `cli/src/localWsServer.ts` keeps 8 unread rows and cuts each text. One fixture folder is renamed.

**Tech Stack:** Rust (`pty/`, cargo), TypeScript (Node 24, vitest) in `cli/`.

**Spec:** `docs/plans/2026-12-08-small-fixes-1208-design.md` (approved), with the PM's decisions of 2026-12-08 folded
into the tasks below. Read the spec beside this plan.

**Base:** `fix/small-fixes-1208` at `a1edb82351` (origin/main). Line numbers below are of that head.

## Global Constraints

- No longer timeout, no sleep, no retry, no skipped test, anywhere. No new feature, field or option.
- Behavior fixes (Tasks 1, 2, 5): red commit first, then the code commit. No-behavior changes (Tasks 3, 4, 6): one
  commit each.
- `ps` rule: a row whose command line cannot be read, or reads empty, has no `native_argv` (the `nativeArgv` key is
  left out of its JSON); `args` stays the image name, for display; the row keeps its start marker and stays in the
  table.
- Keep the `row.nativeArgv.length === 1 && row.nativeArgv[0] === row.executable` guard in
  `cli/src/lib/windows/daemonProcesses.ts` `judgeDaemonProcess`: older pty hosts still send `[executable]`. Only its
  comment changes.
- `app_unread`: the first 8 valid rows; each `text` at most 4,096 UTF-16 units, cut on a whole character (never half a
  surrogate pair).
- Do not touch run-eval's holdout or flow-lead pass tests or the "turn 2 killed at its timeout" test. No release.
- Platforms: Windows (Task 1), Linux/macOS/Windows (Task 2, test only), macOS/Linux (Tasks 3, 4), all (Tasks 5, 6).
- Comments say why. Docs and commit messages in English. Commit only the task's own paths: other tasks run beside you in
  this checkout.

## Review Focus

1. A row with `args` = the image name and no `nativeArgv` reaches every TS reader that falls back from `nativeArgv` to
   `args` tokens (`lib/processTable.ts` `argvPrefix` and `resumeSessionId`, `lib/nativeConversation.ts`,
   `lib/uninstall/ptyHosts.ts`, `lib/windows/cliVersions.ts`, `hook/notify.mjs` `windowsCommandShell`): each must answer
   as it did for `[executable]` (the fallback tokens are the same one word). Existing tests with `nativeArgv: undefined`
   cover the main ones (`daemonProcesses.spec.ts:63`, `processTable.hermesGateway.spec.ts:45`,
   `engineProcessMatch.spec.ts`); the reviewer reads the rest. No new test.
2. A newer CLI on an older host whose unreadable daemon row still says `[executable]`: `judgeDaemonProcess` answers
   unknown (`daemonProcesses.spec.ts:87-89`, which Task 1 leaves green and unchanged).
3. Rows the scan cannot identify (pid 0, System, another user's process, a reused pid): now no `nativeArgv` either. The
   daemon drops them (empty marker, `windowsProcessRow`); the hook keeps them and reads them as no command shell, as
   before. Task 1's test `a_row_the_scan_could_not_identify_has_no_marker_and_no_argv` pins the row.
4. `app_unread` rows that are not valid come before valid ones: they do not count toward the 8. Task 5's test puts one
   first.
5. The ack helper meets a reply that is not the ack it waits for (a `Closed`, another kind's ack), or a stream that
   ends: it panics naming what it read, never waits past `WAIT`. Task 2's helper is written that way; its tests only
   cover the order race.

## Files and order

| Task | What | Files (tests included) | Depends on | Effort |
|---|---|---|---|---|
| 1 | Windows `ps`: no argv for an unread command line | `pty/src/ps.rs`, `pty/src/open_files.rs`, `cli/src/lib/windows/daemonProcesses.ts` | none | xhigh |
| 2 | pty stream test: output before its ack | `pty/tests/stream.rs` | none | high |
| 3 | run-eval probe test: fewer cases | `cli/evals/dial-skill/run-eval.spec.ts` | none | medium |
| 4 | stops check: `run()` with injected steps | `cli/evals/dial-skill/checks/stops.ts`, `cli/evals/dial-skill/checks.stops.spec.ts` | none | high |
| 5 | `app_unread` bound | `cli/src/localWsServer.ts`, `cli/src/localWsServer.spec.ts` | none | high |
| 6 | Fixture 0.7.23 → 0.7.24 | `cli/src/deviceClaude/__fixtures__/codex-hooks/0.7.23/` → `.../0.7.24/` | none | medium |

All six start at once; no two share a file. Longest chain: 1 task. Tasks 3 and 4 measure times: note the load average
with each set (another task's cargo build may run beside them) and say so in the report.

---

### Task 1: Windows `ps`: no argv for an unread command line

The product bug: `Reader::row` (`pty/src/ps.rs:159-196`) sets the marker, then a failed or empty command-line read
leaves `native_argv = [image name]`, so a starting process looks fully identified with a false argv (CI run
47848171962). Every caller sees it: the `processes` op (`panes.rs:797`), `ps --json` and `ps --json --ancestors`
(`cli.rs:284`).

**Files:** modify `pty/src/ps.rs`, `pty/src/open_files.rs:361-377,440,456`, `cli/src/lib/windows/daemonProcesses.ts:39-42`.

**Interfaces — Produces** (top level of `pty/src/ps.rs`, outside `mod windows`, `pub` like `chain` so non-Windows builds
have no dead code):

```rust
/// What the scan read of a process it opened and identified.
pub struct Opened {
    pub created: u64,                    // creation FILETIME: the marker `w:<created>`
    pub image_path: Option<String>,
    pub command_line: Option<Vec<u16>>,  // UTF-16 units; None when it could not be read
}

/// The listed process's row. `opened`: None for one the scan could not identify (pid 0, not opened, pid reused,
/// no creation time). `split` is CommandLineToArgvW on Windows, called only for a non-empty line.
pub fn process_row(pid: u32, parent_pid: u32, executable: String, opened: Option<Opened>,
                   split: impl FnOnce(&[u16]) -> Vec<String>) -> ProcessRowJson

#[cfg(all(test, windows))]
pub(crate) fn started_ping(exe: impl AsRef<std::ffi::OsStr>, dir: &std::path::Path) -> std::process::Child
```

`ProcessRowJson.native_argv` becomes `Option<Vec<String>>` with `#[serde(skip_serializing_if = "Option::is_none")]`.
`started_ping` is `open_files.rs`'s `ping()` moved here unchanged (spawn with piped stdout, read one byte); its doc says
the first byte means the loader has set the process's command line and folder.

- [ ] **Step 1: Extract the row, today's rule kept.** Add `Opened` and `process_row` with today's rule: marker
  `w:<created>` and `image_path` when `opened` is Some; a read, non-empty line gives `args` (the line) and
  `native_argv = Some(split(line))`; anything else gives `args` = the image name and `native_argv = Some(vec![executable])`.
  `Reader::row` calls it on each path (`None` for pid 0, not opened, parent mismatch, no creation time; `Some(Opened {..})`
  after the creation time), passing `split`; it still returns `None` only for an exited process. Change the field to
  `Option<Vec<String>>` and update the Windows tests for the type alone: `snapshot_contains_self_with_command_line`
  (`:357`, read the first word through `as_deref()`), `a_child_is_listed_under_this_process_with_its_command_line`
  (`:386-387`, `let argv = c.native_argv.as_deref().expect("argv")`), `rows_that_cannot_be_read_keep_their_names`
  (`:441`, `Some(vec![idle.executable.clone()])`). JSON is unchanged.
- [ ] **Step 2: Write the failing tests** in the bottom `mod tests` of `ps.rs` (runs on every OS). Values: pid 4242,
  parent 7, `"PING.EXE"`, created `133_000_000_000_000_000`, image path `r"C:\Windows\System32\PING.EXE"`; `split`
  for unread and empty lines is a closure that panics (an empty line must never be split: `CommandLineToArgvW("")`
  gives this process's own path).
  - `a_row_whose_command_line_is_unread_or_empty_keeps_its_marker_and_has_no_argv`: for `command_line` in
    `[None, Some(vec![])]`, the row equals `ProcessRowJson { pid: 4242, parent_pid: 7, executable: "PING.EXE",
    start_marker: "w:133000000000000000", args: "PING.EXE", native_argv: None, image_path: Some(<the path>) }`, and
    `serde_json::to_value(&row)` has `startMarker` and no `nativeArgv` key.
  - `a_row_the_scan_could_not_identify_has_no_marker_and_no_argv`: `opened = None` gives `start_marker: ""`,
    `args: "PING.EXE"`, `native_argv: None`, `image_path: None`; its JSON has neither `nativeArgv` nor `imagePath`.
  - `a_row_with_its_command_line_has_it_split` (passes red and green): the units of `"ping.exe -n 30 127.0.0.1"`, a
    `split` on spaces, gives `args` that line and `native_argv: Some(["ping.exe", "-n", "30", "127.0.0.1"])`.
- [ ] **Step 3: Run** `cargo test --locked --manifest-path pty/Cargo.toml --lib ps::tests` and
  `cargo check --locked --manifest-path pty/Cargo.toml --target x86_64-pc-windows-msvc --all-targets` (the Windows code
  and its tests compile, no new warning; if that target's std is not installed here, say so: PR CI's `windows-pty`
  builds it). Expected: the first two tests FAIL with `native_argv: Some(["PING.EXE"])`, the third passes.
- [ ] **Step 4: Commit the red test** (`pty, Windows ps: test that a process whose command line is unread has no argv (red)`).
- [ ] **Step 5: Implement the rule** in `process_row`: `native_argv` is `Some(split(line))` only for a read, non-empty
  line, else `None`; `args` is the line, else the image name. Update the docs: the module header, the `args` and
  `native_argv` field docs, `split`'s.
- [ ] **Step 6: Windows tests.** Add `started_ping`; in `open_files.rs` delete its `ping()` and call
  `crate::ps::started_ping` at `:440` and `:456` (drop the imports left unused). In `ps.rs`,
  `a_child_is_listed_under_this_process_with_its_command_line` and `ancestors_are_a_process_and_its_parents_nearest_first`
  spawn through `started_ping("ping.exe", &std::env::current_dir().unwrap())` instead of a bare spawn (an event, not a
  sleep; their assertions stay). `rows_that_cannot_be_read_keep_their_names`: `idle.native_argv == None` and the idle
  JSON has no `nativeArgv` key (the `parentPid`, `startMarker` and no-`imagePath` checks stay).
- [ ] **Step 7: Comment** in `daemonProcesses.ts:39-40`, the guard at `:42` kept as is: this host leaves `nativeArgv`
  out when it could not read the command line; a host built before that sends `[executable]`, which shows nothing
  either. The pty host updates on its own schedule (`cli/src/lib/windows/ptyUpdate.ts`), so a newer CLI reads an older
  host's table; without the check that row would read as "not the daemon" and `startIfDown` could start a second one.
  The check goes once no supported host predates the fix.
- [ ] **Step 8: Run** Step 3's two commands, and `cd cli && npx vitest run src/lib/windows/daemonProcesses.spec.ts`.
  Expected: all PASS, no warning. The Windows tests themselves run on PR CI (`windows-e2e`, x64 and arm64).
- [ ] **Step 9: Commit** (`pty, Windows ps: a process whose command line is unread has no argv, not its image name`).
  Say in the report that this is a Windows product bug, not only a flaky test.

### Task 2: pty stream test: output before its ack

For Input and Paste the host writes to the pane, then queues the ack, so the child's output can come first;
`next_reply` (`pty/tests/stream.rs:93-101`) skips it and `read_until` then waits for nothing. Test only: the CLI client
keeps every output frame.

**Files:** modify `pty/tests/stream.rs` (imports `:6`, `read_until` `:60-79`, `next_reply` `:93-101`, the test at
`:393-441`; add the helper and a test).

**Interfaces — Produces:** `next_reply(s: &mut impl Read)` and `read_until(s: &mut impl Read, until: impl Fn(&str) -> bool)`
(bodies unchanged); `fn ack_and_output(s: &mut impl Read, kind: Kind, until: impl Fn(&str) -> bool) -> (serde_json::Value, String)`:
reads frames, appending each output's text (`payload[8..]`), until it has read the `Ack` whose `"for"` is `kind as u8`
and the text so far satisfies `until`, in either order; returns the ack's JSON and the text. Any other reply, the stream
ending, a failed read or `WAIT` passing panics with the frame or what it has so far.

- [ ] **Step 1: Write the failing test** `output_that_comes_before_its_ack_is_kept`: a `Vec<u8>` holding, by
  `write_frame`, an `Output` frame (`7u64` big-endian, then `b"pasted-xyz\r\n"`) followed by an `Ack`
  `{"for": Kind::Paste as u8, "ok": true}`; `ack_and_output(&mut Cursor::new(bytes), Kind::Paste, |t| t.contains("pasted-xyz"))`
  returns that ack JSON and a text containing `pasted-xyz`. Change `next_reply` and `read_until` to `impl Read`, and add
  `ack_and_output` with today's two steps as its body (`next_reply`, then `read_until`, returning the reply's JSON and
  the text).
- [ ] **Step 2: Run** `cargo test --locked --manifest-path pty/Cargo.toml --test stream output_that_comes_before_its_ack_is_kept`.
  Expected: FAIL on the text assertion (empty text).
- [ ] **Step 3: Commit the red test** (`pty: test that the stream test keeps output that comes before its ack (red)`).
- [ ] **Step 4: Implement** `ack_and_output` as in Interfaces. In `subscribing_resizes_and_input_and_paste_reach_the_pane`,
  the input step becomes `ack_and_output(&mut s, Kind::Input, |t| t.contains("got-abc"))` and the paste step
  `ack_and_output(&mut s, Kind::Paste, |t| t.contains("pasted-xyz"))`, each followed by today's assertion of the ack
  (`{"for": .., "ok": true}`); the paste's text keeps `assert!(text.contains("pasted-xyz"))`. The snapshot assertions
  after stay.
- [ ] **Step 5: Run** `cargo test --locked --manifest-path pty/Cargo.toml --test stream`. Expected: PASS.
- [ ] **Step 6: Commit** (`pty: the stream test reads an ack and the output it caused in either order`).

### Task 3: run-eval probe test: fewer cases

**Files:** modify `cli/evals/dial-skill/run-eval.spec.ts:597-598`.

- [ ] **Step 1: Measure before.** From `cli/`, three times, with `uptime` before the set:
  `npx vitest run --config evals/dial-skill/vitest.config.ts evals/dial-skill/run-eval.spec.ts -t 'probes each claude condition once' --reporter=verbose`.
  Note the test's time each run.
- [ ] **Step 2: Change** the test "probes each claude condition once before any case and records counts only in
  probes.jsonl" to run `['--variant', 'baseline', '--agents', 'claude', '--condition', 'clean,crowd,name-only',
  '--cases', 'add-version-flag,api-key-missing', '--approve-harness']` (no `oracle`, no `--reps 2`). Every assertion
  stays as it is.
- [ ] **Step 3: Measure after** as in Step 1, then run the whole file:
  `npx vitest run --config evals/dial-skill/vitest.config.ts evals/dial-skill/run-eval.spec.ts`. Expected: PASS.
- [ ] **Step 4: Commit** (`Dial skill evals: the probe test runs one agent, one rep`), and report the before and after
  times with their load averages.

### Task 4: stops check: `run()` with injected steps

**Files:** modify `cli/evals/dial-skill/checks/stops.ts:638-659`, `cli/evals/dial-skill/checks.stops.spec.ts`
(`:485-495`, `:924-930`, `:1094-1129`).

**Interfaces — Produces** (in `stops.ts`):

```ts
/** The control's one run and one stop's passes: the real ones unless a spec gives stand-ins. */
export interface Steps { loss?: typeof loss; stop?: typeof stop }
export async function firstLoss(most: number, o: StopOptions & Pick<Steps, 'loss'> = {}): Promise<number>
export interface RunOptions extends StopOptions, Steps { losses?: number }
export async function run(out: Out, o: RunOptions = {}): Promise<Claim[]>
```

Each defaults to the real `loss` and `stop`; neither passes the step keys on to the steps (only `StopOptions`).
`checks/login.ts`, `checks.login.spec.ts`'s mock of `run` and `runEvalCodex.real.spec.ts`'s `firstLoss(LOSSES_MAX, o)`
are unchanged and keep the real steps.

- [ ] **Step 1: Measure before.** From `cli/`, three times, with `uptime`:
  `npx vitest run --config evals/dial-skill/vitest.config.ts evals/dial-skill/checks.stops.spec.ts -t '^the check ' --reporter=verbose`.
- [ ] **Step 2: Inject the steps** in `stops.ts` as in Interfaces. Nothing else changes.
- [ ] **Step 3: Rewrite the four tests** of `describe('the check')` that run every pass (`:1100-1129`) to call
  `run(out, { ...on, loss, stop })` with stand-ins: `loss` records `'control'` in a `calls` list and fires on the runs a
  test says; `stop(name)` records `name` and returns `{ name, faults }`. Each keeps its assertions on the claims and the
  lines, and adds the order:
  - "shows each stop once the control has fired": fires on run 1; `calls` is `['control', ...STOPS]`; `leaves()` stays.
  - "none is shown where the control did not fire, in as many runs as it may make": never fires, `losses: 3`; `calls`
    is three `'control'` then `...STOPS`.
  - "a stop with a fault is not shown, and says which": fires on run 1; every stop but `SIGTERM`, `the runner killed
    outright` and `the safe stop` returns `["the case's row is not its own"]`.
  - "none is shown with a Codex that does not save": fires on run 1; every stop returns
    `['the login is not what the server gave last']`.
  The two tests that end early on a real `run()` ("begins nothing it has no time for", "has an end of its own where
  nobody gives it one") stay as they are.
- [ ] **Step 4: Move the process counts.** In `it.each(STOPS)('%s: where its Codex is left alone, …')` (`:485`) add
  `expect(pids()).toHaveLength(name === 'the safe stop' ? 2 * 3 + 2 : 3)` (a pass is three stand-in starts; the safe
  stop's two passes each run a command too). In "before it is saved, the login is lost" (`:924`), right after
  `killed(0, on)`, add `expect(pids()).toHaveLength(1)` (a run of the control is one start). Together with the calls
  above they hold what `1 + 7 * 3 + 2` and `3 + 7 * 3 + 2` held.
- [ ] **Step 5: Show the new tests catch a broken combination** (not committed): make `run()` show a stop whatever its
  faults, run the four tests, and see them fail; restore. Then make it run the stops before the control, run, see them
  fail; restore. Report which tests failed for each break.
- [ ] **Step 6: Measure after** as in Step 1, then run the files that use `stops.ts`:
  `npx vitest run --config evals/dial-skill/vitest.config.ts evals/dial-skill/checks.stops.spec.ts evals/dial-skill/checks.login.spec.ts`.
  Expected: PASS.
- [ ] **Step 7: Commit** (`Dial skill evals: the stops check's combination is tested with stand-in steps`), and report
  the before and after times with their load averages, and Step 5's result.

### Task 5: `app_unread` bound

Today every row and its whole text are kept (`cli/src/localWsServer.ts:588-605`); only the 512 KiB frame bounds them.

**Files:** modify `cli/src/localWsServer.ts`, `cli/src/localWsServer.spec.ts` (beside the test at `:214`).

**Interfaces — Produces:** `function appUnreadFrom(payload: unknown): UnreadNotification[]` beside `appSwarmsFrom`
(`:176`), not exported: today's per-row check, stopping at 8 rows (the window's own ceiling: the desktop sends the
dial's eight, `desktop/lib/state/app_state.dart` `_announceUnreadToDial`), each `text` cut to 4,096 UTF-16 units; when
the cut would leave a high surrogate last, that unit is dropped too. The handler calls
`options.onAppUnread(appUnreadFrom(parsed.payload))`.

- [ ] **Step 1: Write the failing test** `it('keeps the first 8 unread rows, each text cut to 4,096 characters on a whole character')`,
  set up as the test at `:214` (`onAppUnread: unread`, a `machine_select` first). Two `app_unread` frames:
  - First: an invalid row `{ agentId: '', machineId: 'm', text: 'x' }`, then 9 rows `{ agentId: \`a${i}\`, machineId: 'm', question: false, text: \`t${i}\` }`
    (i = 0..8). The first call gets exactly rows `a0`..`a7`.
  - Second: texts `'a'.repeat(5000)`, `'a'.repeat(4095) + '😀' + 'b'` and `'a'.repeat(4094) + '😀'`. The second call's
    texts are `'a'.repeat(4096)`, `'a'.repeat(4095)` (the astral character at the cut dropped, never split) and
    `'a'.repeat(4094) + '😀'` (kept whole).
- [ ] **Step 2: Run** `cd cli && npx vitest run src/localWsServer.spec.ts -t 'unread'`. Expected: FAIL (9 rows, whole
  texts).
- [ ] **Step 3: Commit the red test** (`Local WebSocket: test that app_unread keeps 8 rows and cuts long text (red)`).
- [ ] **Step 4: Implement** `appUnreadFrom` as in Interfaces; its comment says why (the frame is parsed in a file the
  core loads; 4,096 is far past what a drawer row shows, so the dial's words and read matching do not change).
- [ ] **Step 5: Run** `npx vitest run src/localWsServer.spec.ts` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Commit** (`Local WebSocket: app_unread keeps the window's 8 rows, each text at most 4,096 characters`).
  `npm run test:core` runs once on the final head (Verification), not here.

### Task 6: Fixture 0.7.23 → 0.7.24

The onFailure-free Codex hooks first shipped in CLI 0.7.24 (#4782 came after 0.7.23).

**Files:** rename `cli/src/deviceClaude/__fixtures__/codex-hooks/0.7.23/` to `cli/src/deviceClaude/__fixtures__/codex-hooks/0.7.24/`.

- [ ] **Step 1: Rename** with `git mv cli/src/deviceClaude/__fixtures__/codex-hooks/0.7.23 cli/src/deviceClaude/__fixtures__/codex-hooks/0.7.24`.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/deviceClaude/command.spec.ts -t 'every Codex hook set shipped'`.
  Expected: PASS, the hook cases named `0.7.24 …`, none `0.7.23 …`.
- [ ] **Step 3: Commit** (`Codex hooks: name the onFailure-free fixture by the CLI that shipped it, 0.7.24`).

---

## Verification

**Checks the repo requires that PR CI does not run** (`docs/validation-and-release.md`, "What PR CI does not run";
`cli/AGENTS.md` rule 4), each once on the final head by a tester, on a Mac:

1. `cd cli && npm run test:core`. `localWsServer.ts` is loaded by the core (`cli/src/architecture.coreFiles.txt`), so
   the spec requires it though `scripts/local-checks.py` selects `cli-core` only for `src/core/` and `src/services/`.
   Its receipt goes in the PR body's one `harness-local-checks` fence, beside the one below, in the shape `--run` writes
   (`check: "cli-core"`, `command: "npm run test:core"`, `cwd: "cli"`, `head`, `status: "passed"`, `passed`,
   `platform: "macos"`); process-checks accepts a valid receipt of any known check.
2. `python3 scripts/local-checks.py --run`: it selects `cli-pty` because `pty/` changes (builds this head's
   `harness-pty`, then `npm run test:terminal-contract` against it; macOS only). It refuses a tree with untracked files,
   and this checkout holds the uncommitted spec and plan: run it in a clean worktree of the final head made for it, and
   remove that worktree after, by its exact path.
3. The dial-skill eval specs, which no CI runs (`cli/evals/dial-skill/vitest.config.ts` keeps them out on purpose):
   `cd cli && npx vitest run --config evals/dial-skill/vitest.config.ts evals/dial-skill/run-eval.spec.ts evals/dial-skill/checks.stops.spec.ts evals/dial-skill/checks.login.spec.ts`.
   Expected: PASS. They use stand-ins, a throwaway HOME and temp folders, never a real Codex or login (`*.real.spec.ts`
   stays out). Linux is not run: no CI runs these specs there, and the change is platform-neutral; the PR says so.

**Run by PR CI on its own; no run by hand:**
- `windows-e2e` (calls `.github/workflows/windows.yml`), on `windows-latest` x64 and `windows-11-arm` arm64, since
  `pty/` is Windows-only code: `cargo test` in `pty/` runs the `ps.rs` and `open_files.rs` Windows tests (the two ping
  scans now wait for the first byte) and `tests/stream.rs` on ConPTY; the Windows CLI specs cover
  `cli/src/lib/windows/`. `windows.yml` also has a `workflow_dispatch`, but PR CI already runs these tests on Windows:
  do not start it.
- `pty-checks` (Linux): the new `ps` and stream tests, the stream suite on a real host, and the pty host's terminal
  contract.
- `cli-typecheck` and `cli-tests` (Linux): `localWsServer.spec.ts`, `command.spec.ts`, `daemonProcesses.spec.ts`.

None of the four tests is in "Recorded flaky tests", so no record changes.

**End to end: none.** Task 1 changes when one optional field is present, in rows every reader already treats as
"argv unknown": the pure rule is tested on every OS, and the real scan on Windows by PR CI. Tasks 2-4 change tests only.
Task 5 is a parse bound tested through a real WebSocket server. Task 6 renames a fixture. No user flow changes. No check
needs a person's login or eye, and none touches production. No workflow is proposed: the eval specs stay off CI by
design.

**For the PR body:** fix 1 is a Windows product bug (`ps` reported the image name as the real argv of a process the
loader had not yet set up, with a valid marker), not only a flaky test; the red and green commits of Tasks 1, 2 and 5;
Tasks 3 and 4's before and after times with their load averages, saying if the machine was busy; Task 4's broken-
combination evidence; the `cli-pty` and `cli-core` receipts in one fence; the platforms (Windows, Linux, macOS).
