# A read-only command never fails on the own-modes marker; macOS-only e2e specs run in CI (#5514)

Issue: #5514 (approved by the PM as filed, comment 7735364191). Leader: Leader01, tab 8d84c1. Builder: Builder03.

**Decisions.** Leader01's go on this spec (2026-12-15, message mxlje079): the four builder's calls below stand; the fix
in `load()` is right because it also covers the daemon's `writeBlocked` trap; PR A ships first; PR B (the workflow)
is its own PR and goes to Leader01 for its two security reviews when ready; the PR-CI-on-Mac gap goes in the final
report's Found, not done.

## Why

On macOS, `harness status` run inside an agent's sandbox (Codex's seatbelt) exits 1 with nothing on stdout when the data
folder has no `registry.json` yet. The agent or person gets no answer at all, not the "out of reach" line that tells
them to run it outside the sandbox. `cli/e2e/sandbox.e2e.ts:80` asserts that line, but CI never runs that spec on a
Mac, so it has been red unseen since about #4489 (2026-11-19).

Reproduced on `main` at `93b8513226` on this Mac (macOS, Node 24.22.3, throwaway home):
`npx vitest run --config vitest.e2e.config.ts e2e/sandbox.e2e.ts` fails at line 80, `expected '' to contain 'out of
reach'`, in 8 s.

## Cause

`status()` (`cli/src/cli.ts` ~2794) calls `registry.load()` whenever the daemon does not look alive (in the sandbox
the liveness signal is refused, so it never does). `Registry.load()` (`cli/src/lib/registry.ts` ~1358) writes the
own-modes marker (`<dataDir>/registry-own-modes`, "this machine's saved rows were cleared of forced permission modes
once") in two places:

1. **No `registry.json`** (the outer `catch`, ~1658): `atomicWriteJson(OWN_MODES_FILE, …)` sits outside any `try`.
   A refused write throws out of `load()`, out of `status()`, and the CLI exits 1 before printing. This is the reported
   bug. The write has thrown since the own-modes sweep added it (`3a393e7e34`, #3493, 2026-11-07); #4489 only made
   it a `'trust'` write.
2. **`registry.json` present, marker absent** (~1652, inside the `try`): a refused marker write lands in the outer
   `catch`, which sees `registry.json` exists, sets `writeBlocked = true` and logs "registry is unreadable; refusing
   to overwrite it". In the sandbox `status` still prints, but with a false error line. In the **daemon**
   (`core/main.ts:620` calls the same `load()`), one failed marker write (a full disk, a permission slip) leaves the
   registry refusing every save for the life of the process.

No other CLI command calls `registry.load()` (checked: the only callers are `cli.ts` status, `core/main.ts` and a test
fixture). So "every read path" is `status`, and the fix belongs in `load()` itself, where it also covers the daemon.

## Goals

1. A failed own-modes marker write never fails `load()`, never sets `writeBlocked`, and never reads as "registry is
   unreadable". `harness status` in the sandbox prints its block ("◌ out of reach …") and exits as it does outside.
2. A failed marker write is logged once per process, with its error kind only (`errorKind`), never its path or words:
   `[registry] own-modes marker not written · <kind>` (wording is the implementer's within that shape).
3. CI runs every e2e spec that runs only on macOS, or names why it cannot; the same for Windows-only specs. A new
   macOS-only or Windows-only spec that no OS job runs fails a check, so this cannot go silent again.
4. The PR gives the macOS job's time before and after.

## Non-goals

- Other writes inside `load()`: the boot marker is already best-effort (`writeBoot` swallows); the pre-v2 backup write
  keeps blocking writes when it fails (no conversion without its rollback copy); quarantine already handles its own
  failure. Not changed.
- `status`'s own `registry.flush()` after `load()`: it already catches and logs.
- PR CI (`ci.yml`'s `linux-e2e`) still runs a PR's own e2e files on Linux only, so a PR that changes a macOS-only spec
  is not run on a Mac before merge. Out of this item; the final report carries it under Found, not done (Leader01).
- Linux-only specs.

## Anti-goals

- Making `status` skip `load()` in the sandbox, or catching only in `status`: it would leave the daemon's
  `writeBlocked` trap and the false "unreadable" line.
- Running the whole e2e suite on macOS (about 230 minutes of test time; macOS runners are 5 of the account's 20).
- A guard that passes because a spec was skipped: a listed macOS spec that runs no test fails the job.

## Approaches

**The fix.**
- **A (chosen): one helper in `Registry` for the marker write**, used at both places, that catches, logs once per
  process and returns. `load()` then behaves as if the marker were written, except that the next `load()` sweeps the
  forced modes again. That sweep is idempotent on rows already cleared; the only cost is that a mode the person set
  that equals a forced one is cleared again, and only on a machine whose data folder refuses writes (where no save
  lands either).
- B: catch around `registry.load()` in `status()` only. Rejected: misses the daemon trap and the false log line (Cause 2).
- C: skip `load()` in `status()` when sandboxed. Rejected: the same, and `status` then reads nothing.

**The CI gap.**
- **A (chosen): a named macOS file list, run by the macOS job in `cli-e2e.yml`, plus a guard spec.** A vitest config
  (`cli/vitest.e2e.macos.config.ts`) includes the macOS-only files; the macOS job runs it beside the full-disk tests.
  A unit spec reads every `cli/e2e/*.e2e.ts` and fails when a file has a platform gate that keeps it off Linux
  (a `describe`/`it`/`test` `.skipIf`/`.runIf` condition naming `'darwin'` or `'win32'` that does not run on Linux)
  and the file is in neither the macOS config, the Windows config (`vitest.e2e.windows.config.ts`, run by
  `windows.yml`), nor a short reasons list in the spec (file → why no OS job runs it).
- B: run the full suite on a macOS runner nightly. Rejected: cost (above).
- C: the list alone, no guard. Rejected: it drifts the same way the old job did.

**Pull requests: two, from this one item** (the PM allowed the split; the leader asked for it if quicker).
- **PR A, `fix/5514-sandbox-status-read`:** the registry fix, its unit spec, and this spec and plan. CLI only, so it
  merges through the PM's batch with PR CI plus the local gates, and the CLI ships on merge.
- **PR B, `chore/5514-macos-e2e-job`:** the macOS config, the guard spec, and the `cli-e2e.yml` job change. It needs
  two independent security reviews in its body and the PM's hand merge, and runs `cli-e2e.yml` once by hand on its
  branch to show the job green and its time. It does not wait on PR A to start, but the sandbox spec in it is green
  only once PR A is on `main`; PR B is rebased onto `main` after PR A merges and its run is taken then.

## The fix, in detail

- `cli/src/lib/registry.ts`: a private helper (e.g. `markOwnModes()`) wraps `atomicWriteJson(OWN_MODES_FILE, Date.now(),
  'trust')` in `try`/`catch`; on failure it logs once per process (a module-level flag) with `errorKind(error)`. Both
  call sites use it. Nothing else in `load()` changes.
- `status()` in `cli.ts` is unchanged: once `load()` no longer throws, it prints its block. (If the plan finds
  `status` still exits non-zero in the sandbox for another reason, that is a finding for the leader, not a guess.)

## The CI gap, in detail

Inventory at `93b8513226` (the plan re-checks it; a file whose gate is reached through a constant counts too):

| Spec | Gate | Today |
|---|---|---|
| `sandbox.e2e.ts` | describe, darwin + `sandbox-exec` | never run in CI |
| `deviceCmux.e2e.ts` | describe, darwin | never run in CI |
| `dialTerminalFollow.e2e.ts` | describe, darwin | never run in CI |
| `dialTerminalVoice.e2e.ts` | describe, darwin | never run in CI |
| `dialTmuxTerminal.e2e.ts` | describe, darwin | never run in CI |
| `dialVscodeFollow.e2e.ts` | describe, darwin | never run in CI |
| `dialHerdrTerminal.e2e.ts` | describe, darwin + a herdr binary | never run in CI |
| `identityHoldVisible.e2e.ts` | describe, darwin | never run in CI |
| `deviceCodex.e2e.ts` | one `it`, darwin | that test never run |
| `dialAppFilter.e2e.ts` | one `it`, darwin | that test never run |
| `enginehomes.e2e.ts` | one `it`, darwin | that test never run |
| `dialAppEvalIterm.e2e.ts` | describe, darwin | run by its tester by hand (an eval) |
| `dialAppEvalChatgpt.e2e.ts` | one `it`, darwin | that test run by hand (an eval) |
| `diskfull.e2e.ts`, `updateHostile.e2e.ts` | `DISKFULL=1` + darwin | run by `e2e (macOS, full disk)` |
| `dialWindows.e2e.ts`, `dialWindowsAppSessions.e2e.ts`, `dialWindowsTools.e2e.ts` | win32 | run by `windows.yml` (Windows config) |

- Each macOS-only file runs on the macOS runner (`macos-15`, as the full-disk job), or is named in the guard's reasons
  list with why it cannot (for example a GUI app or a binary the runner cannot have). A file with one darwin-only
  `it` runs whole, unless it is long enough that a `-t` filter is clearly better; the plan decides per file with its
  measured time.
- A listed file that runs no test on the runner fails the job (as `agent-browser-podman` requires every case to pass
  without skipping), so a missing binary cannot turn into a silent pass.
- **Each candidate is run on this Mac first** (throwaway homes, `HARNESS_TEST_WORKERS=4`) before it goes in the
  config. One red on `main` for a cause outside this item: a small fix whose cause is clear goes in PR B (red then
  green, named in its body, as phases.md says of a failure not the branch's); otherwise the file stays out of the
  config with a reasons entry `red on main: <cause>`, and the final report carries it under Found, not done. The job
  never ships red. (Builder's call, from phases.md and the PM's "added to its OS job or named with the reason".)
- **The dial evals** (`dialAppEvalIterm.e2e.ts`, whole file macOS-only; `dialAppEvalChatgpt.e2e.ts`, one darwin `it`)
  are measurements against a checked-in baseline that the eval climb rewrites; `ci-plan.py` already says the iTerm2
  eval is run by its tester. They stay out of the nightly job, each with a reasons entry. (Builder's call.)
- **The guard's truth is the vitest configs** (`vitest.e2e.macos.config.ts`, `vitest.e2e.windows.config.ts`) plus its
  reasons list. `scripts/ci-plan.py`'s `LINUX_E2E_NEVER` answers another question (which files PR CI's `linux-e2e`
  never runs) and is not changed or duplicated; touching `scripts/` would also run every suite on PR B. (Builder's
  call.)
- **Runs by hand:** the plan qualifies every file on this Mac first, so one run is expected. A runner-only failure
  (herdr, Xcode's tools, `sandbox-exec`, the timeout) is fixed or the file is moved to the reasons list, and the
  workflow runs once more on the new head, as any failed check reruns after its fix; never two at once. A herdr
  binary is not downloaded into the workflow: `dialHerdrTerminal.e2e.ts` gets a reasons entry if the runner has none.
  (Builder's call.)
- Windows: the plan confirms `windows.yml` runs the Windows config on the nightly or on every PR that touches those
  files; if a Windows-only spec is run nowhere, it is added to the Windows config or named with its reason.
- **Times.** Before: `e2e (macOS, full disk)` took 3:34 to 4:31 in the last four nightly runs (2026-12-11 to
  2026-12-15). After: the macOS job's time in PR B's run by hand, stated in PR B's body.

## Tests (red first)

- **e2e, on this Mac:** `cli/e2e/sandbox.e2e.ts` as it is: red on `main` (above), green with the fix. No change to the
  spec is needed.
- **Unit:** a registry spec (beside `registry.diskFailure.spec.ts` or in it) where the marker write is refused: with
  no `registry.json`, `load()` does not throw and the registry is writable; with a `registry.json` and no marker,
  `load()` keeps its rows, `writeBlocked` stays false, no "unreadable" line; two loads log the failure once.
- **Guard:** the guard spec itself, red when a darwin-only file is added to neither list (its own fixture), green on
  the real tree.

## Constraints

- `registry.ts` is a core-loaded file: PR A needs the `cli-core` local gate (`npm run test:core`, macOS) and the other
  local gates `scripts/local-checks.py` names, with receipts in the body before ready.
- This Mac is shared (Builder05's Codex climb runs here): every test with `HARNESS_TEST_WORKERS=4`, every daemon in a
  throwaway home; never Ken's daemon (port 18473), app, `~/.harness`, `~/.claude` or `~/.codex`.
- Workflow change: one run of `cli-e2e.yml` by hand on PR B's branch, at most one heavy workflow at a time.
- Platforms: macOS (the sandbox) is the one affected. Linux and Windows run the same `load()`; the unit spec runs on
  PR CI's Linux, and the Windows job covers Windows.

## Left to the builder

The helper's name and log wording within Goal 2; the guard's exact parsing (it may err on the side of flagging, with
a reasons entry); per-file whole-run versus `-t`; how the job checks that each listed file ran a test.
