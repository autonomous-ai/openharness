# Codex hook trust on a real Codex, by hand and weekly (#4853) Implementation Plan

> **For agentic workers:** run this plan with hn-crew, as docs/joining.md phase 3 says: one implementer per task, test
> first, from a queue. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A GitHub workflow, by hand and weekly, that runs real Codex (0.172.0 and `@latest`) in a container with no
network against the Harness Codex plugin as Harness installs it, and goes red when Codex refuses or fails its hooks.

**Architecture:** One new e2e file drives a real Codex TUI in a private tmux server against an `IsolatedDaemon` started
from a given CLI bundle, a fake dial and the eval's stub model. One script (`run.sh`) builds the image and runs that file
in a container with `--network none`, the same way on the runner (Docker) and on a Mac (Podman). The workflow builds the
bundle from the CLI ref under test, calls `run.sh`, writes each Codex version's result to the step summary with a small
tested script, and uploads the evidence. `scripts/ci-health.py` reports the latest completed scheduled run.

**Tech Stack:** TypeScript (vitest e2e harness), POSIX sh, a Containerfile (`node:24-bookworm`), GitHub Actions,
Python 3 (scripts and their `unittest` tests).

**Spec:** `docs/plans/2026-12-08-codex-hook-trust-workflow-design.md`

## Global Constraints

- Codex: `@openai/codex@0.172.0` and `@openai/codex@latest`, each installed from npm in its own prefix at image build;
  the resolved latest version is recorded (it is in the case's title).
- The container runs with `--network none`; the image build is the only step with network.
- Workflow `.github/workflows/codex-hook-trust.yml`: `workflow_dispatch` (input `cli_ref`, empty = the run's own ref)
  and a weekly `schedule`; `ubuntu-24.04`; one job; `timeout-minutes` bounded; `permissions: contents: read` only.
- The scheduled run tests the newest released CLI: the highest `vX.Y.Z_cli` tag. A run by hand tests its own ref, or
  `cli_ref` when given.
- The step summary names the CLI under test and each Codex version's result (passed, or failed with its reasons).
- The workflow writes nothing outside its run: no issue, comment, push or release; no secret is used.
- No real account, production or secret: stub model on 127.0.0.1 (`cli/evals/dial-skill/lib/codexStub.ts`), the dummy
  key `sk-dummy-not-a-key`, the fake dial (`cli/e2e/harness/desk.ts`), `IsolatedDaemon` (`cli/e2e/harness/daemon.ts`).
- Evidence carries no hash values and no content beyond the stub's fixed words (`hook trust probe`,
  `touch hook-trust-probe`, `Stub answer`).
- The new e2e file is excluded from PR CI's `linux-e2e` (`LINUX_E2E_NEVER`) and from the nightly
  (`cli/vitest.e2e.ci.config.ts`), as `cli/e2e/agentBrowserPodman.e2e.ts` is.
- No change to the product's plugin install or trust code (`cli/src/`, `plugins/`).
- English everywhere outside chat; comments say why. Platforms: Linux (runner and container); macOS only as the Podman
  host of the local check.

## Review Focus

1. **Codex changes its wording** (the hook review dialog, "Hook failed", or the approval dialog): a pattern that stops
   matching may drop a reason, never turn refused hooks into a pass. A case passes only with positive evidence, the
   start hook's line in the model's first request and the asked and Stop hooks at the devices, and no dialog or failure
   seen. An approval dialog the test cannot find
   fails as `no approval dialog`, which names the test, not the trust (Task 3).
2. **A run with no verdict** (the image build failed on an npm outage, the container crashed, no case collected, a
   case skipped): red, and the summary says why, never green (Task 4, `test_no_result_file_fails`,
   `test_a_skipped_case_fails`, `test_no_case_fails`, and `test_a_run_with_no_verdict_fails_its_result_step`: the
   workflow names `bash` as its shell, as GitHub's unnamed default `bash -e` has no pipefail and the result step's exit
   would be lost in its pipe to `tee`).
3. **The container reaches the network** (`run.sh` edited, an engine that ignores `--network none`): the cases fail at
   their network check before any Codex runs (Task 3, each case's first step; not a `beforeAll`, whose failure vitest
   reports as skipped cases with no reason in its JSON).
4. **A run that never built the CLI** (failed at checkout or before): CI health says the CLI is not recorded, never a
   ref it did not test, and never the raw expression of a skipped step's name (Task 2,
   `test_a_run_that_never_built_the_cli_names_none`).
5. **A run by hand shows in CI health** (the post-merge red dispatch, a branch's run): CI health asks only for
   `event=schedule`, and shows none before the first scheduled run (Task 2,
   `test_shows_none_before_the_first_scheduled_run`).
6. **`cli_ref` is outside text**: it reaches the shell only through `env`, and a value outside
   `[A-Za-z0-9._/-]`, starting with `-` or holding `..` is refused before any checkout (Task 4,
   `test_cli_ref_reaches_the_shell_only_through_env`).

---

## How a workflow file is validated before merge

`workflow_dispatch` needs the file on `main`, so the workflow first runs after the merge (Verification V2). Before it:
- **actionlint** in PR CI's `plan` job (`Validate the integration workflows`, actionlint v1.7.12 with the runner's
  shellcheck): Task 4 adds `.github/workflows/codex-hook-trust.yml` to its list, and its test pins that. Locally the
  implementer runs the same version:
  `GOTOOLCHAIN=go1.26.8 go run github.com/rhysd/actionlint/cmd/actionlint@v1.7.12 .github/workflows/codex-hook-trust.yml .github/workflows/ci.yml`
  (Go, actionlint and shellcheck are on the builder's Mac).
- **`scripts/tests/test_codex_hook_trust.py`** parses the workflow's text, as `test_cli_e2e_workflow.py` and
  `test_pr_e2e_jobs.py` do, in `process-checks` (whose sparse checkout holds `.github/` and `scripts/`, so these tests
  read nothing under `cli/`).
- **`shellcheck cli/e2e/codexHookTrust/run.sh`** (Task 3).
- **What it runs** is proven before merge by Verification V1: the same `run.sh`, Containerfile, e2e file and result
  script, with Podman on the Mac.

## Files

| File | Task | What it holds |
| --- | --- | --- |
| `scripts/ci-plan.py`, `scripts/tests/test_ci_plan.py`, `cli/vitest.e2e.ci.config.ts` | 1 | the exclusions |
| `scripts/ci-health.py`, `scripts/tests/test_ci_health.py` (new) | 2 | the latest scheduled Codex hook trust run in CI health |
| `cli/e2e/codexHookTrust.e2e.ts` (new) | 3 | the check: one case per Codex install |
| `cli/e2e/codexHookTrust/Containerfile` (new) | 3 | Node, tmux, both Codex versions, the CLI's packages; runs the file |
| `cli/e2e/codexHookTrust/run.sh` (new) | 3 | build, run with no network, copy the results out; Docker or Podman |
| `.github/workflows/codex-hook-trust.yml` (new) | 4 | the workflow |
| `scripts/codex-hook-trust-result.py` (new), `scripts/tests/test_codex_hook_trust.py` (new) | 4 | each version's result, the summary, the verdict; the workflow's tests |
| `.github/workflows/ci.yml` | 4 | actionlint's list |
| `docs/validation-and-release.md` | 5 | the docs |

Dependencies: Task 4 needs Task 2 (it imports `CLI_STEP`). Tasks 1, 2, 3 and 5 need none. Longest chain: Task 2 →
Task 4. Task 3 is the longest single task and runs only while it holds the builder's Podman turn; V1 starts after
Task 3 lands, so their Podman runs never overlap.

---

### Task 1: Leave the new file out of PR CI and the nightly

**Files:**
- Modify: `scripts/ci-plan.py` (`LINUX_E2E_NEVER` and the comment above it, ~line 238-245)
- Modify: `cli/vitest.e2e.ci.config.ts` (`exclude` and the "Left out" comment)
- Test: `scripts/tests/test_ci_plan.py` (`test_some_files_never_run_on_linux`, ~line 832)

**Depends on:** none. **Effort:** `medium`.

- [ ] **Step 1: Write the failing test.** Add `"cli/e2e/codexHookTrust.e2e.ts"` to the tuple in
  `test_some_files_never_run_on_linux` (beside `agentBrowserPodman.e2e.ts`), and to its comment ("Codex hook trust
  runs in its own workflow").
- [ ] **Step 2: Run it to see it fail.**
  `python3 -m unittest discover -s scripts/tests -p 'test_ci_plan.py' -k some_files_never_run_on_linux`
  Expected: FAIL, `'cli/e2e/codexHookTrust.e2e.ts' not found in {...}`.
- [ ] **Step 3: Commit the red test.**
- [ ] **Step 4: Implement.** Add the path to `LINUX_E2E_NEVER`, with the comment's reason: real Codex in a container,
  run weekly and by hand by `codex-hook-trust.yml`. Add `'e2e/codexHookTrust.e2e.ts'` to the CI config's `exclude`,
  and to its "Left out" comment (its own workflow builds an image and runs real Codex with no network).
- [ ] **Step 5: Run the planner's tests.** `python3 -m unittest discover -s scripts/tests -p 'test_ci_plan.py'`
  Expected: PASS, including `test_the_dial_host_files_are_the_ones_cli_e2e_leaves_out` (every file the CI config
  excludes is in `LINUX_E2E_NEVER`; it runs on this full checkout).
- [ ] **Step 6: Commit.**

### Task 2: CI health reports the latest scheduled Codex hook trust run

**Files:**
- Modify: `scripts/ci-health.py`
- Create: `scripts/tests/test_ci_health.py`

**Depends on:** none. **Effort:** `medium`.

**Interfaces:**
- Produces: `CLI_STEP = "Build the CLI at "` in `scripts/ci-health.py`, the prefix of the workflow step whose name
  carries the CLI ref under test (Task 4 names its step `Build the CLI at ${{ steps.ref.outputs.ref }}`). The spec asks
  for one job, whose name cannot use a step's output; a step's name can, and the jobs API that `ci-health.py` already
  reads returns it.
- Produces: the report key `last_codex_hook_trust`: `None` before the first scheduled run, or
  `{url, conclusion, cli, completed_at, age_minutes}` with `cli` `None` when not recorded. Only scheduled runs
  (`event=schedule`): a run by hand, such as the post-merge red dispatch, stays in Actions only (PM).

- [ ] **Step 1: Write the failing tests** in `scripts/tests/test_ci_health.py`. Load the script with
  `importlib.util.spec_from_file_location` (as `test_record_ci_validation.py` does); replace its `api` with a fake that
  answers by path and records each path; set `GITHUB_REPOSITORY`, `RUNNER_TEMP` and `GITHUB_STEP_SUMMARY` to a temporary
  folder's files; run `main()`; read `ci-health.json` and the summary. The fake answers `actions/runs?per_page=100` and
  the `cli-e2e.yml` query with empty lists, and fails the test on any path it does not know (so a query without
  `event=schedule` cannot pass).

```python
TRUST_RUNS = "actions/workflows/codex-hook-trust.yml/runs?event=schedule&status=completed&per_page=1"

def test_reports_the_latest_completed_scheduled_run(self):
    # run 7: conclusion "failure", event "schedule", html_url ".../runs/7",
    # updated_at "2026-12-07T03:50:00Z"; its job's steps include
    # {"name": "Build the CLI at v0.7.27_cli", "conclusion": "success"}
    report = self.run_health(trust_runs=[RUN_7], jobs={7: [JOB]})
    self.assertIn(TRUST_RUNS, self.asked)
    trust = report["last_codex_hook_trust"]
    self.assertEqual({k: trust[k] for k in ("url", "conclusion", "cli", "completed_at")},
                     {"url": ".../runs/7", "conclusion": "failure", "cli": "v0.7.27_cli",
                      "completed_at": "2026-12-07T03:50:00Z"})
    self.assertGreater(trust["age_minutes"], 0)
    self.assertIn("Last scheduled [Codex hook trust](.../runs/7): **failure**", self.summary)
    self.assertIn("CLI `v0.7.27_cli`", self.summary)

def test_shows_none_before_the_first_scheduled_run(self):
    # Only runs by hand exist: the scheduled query answers an empty list.
    report = self.run_health(trust_runs=[], jobs={})
    self.assertIn(TRUST_RUNS, self.asked)
    self.assertIsNone(report["last_codex_hook_trust"])
    self.assertIn("No scheduled Codex hook trust run yet.", self.summary)

def test_a_run_that_never_built_the_cli_names_none(self):
    # Its build step skipped: GitHub may keep the name's raw expression.
    job = {"name": "Codex hook trust", "steps": [
        {"name": "Build the CLI at ${{ steps.ref.outputs.ref }}", "conclusion": "skipped"}]}
    report = self.run_health(trust_runs=[RUN_7], jobs={7: [job]})
    self.assertIsNone(report["last_codex_hook_trust"]["cli"])
    self.assertIn("CLI not recorded", self.summary)
```

- [ ] **Step 2: Run them to see them fail.** `python3 -m unittest discover -s scripts/tests -p 'test_ci_health.py'`
  Expected: FAIL with `KeyError: 'last_codex_hook_trust'`.
- [ ] **Step 3: Commit the red tests.**
- [ ] **Step 4: Implement.** In `main()`:
  `api("actions/workflows/codex-hook-trust.yml/runs?event=schedule&status=completed&per_page=1")`;
  for its one run, `api(f"actions/runs/{id}/jobs?per_page=100")`; `cli` is the rest of the first step name that starts
  with `CLI_STEP` and whose `conclusion` is not `skipped`, else `None`. Add `last_codex_hook_trust` to the report, and
  one summary line after the E2E line:
  `Last scheduled [Codex hook trust](<url>): **<conclusion>**, <age in days, one decimal> days ago, CLI `<cli>`.` (or
  `CLI not recorded.`), or, before the first scheduled run, `No scheduled Codex hook trust run yet.` Update the module docstring's one line if it no longer
  fits. Bounded: one run, one jobs page.
- [ ] **Step 5: Run the tests.** Same command. Expected: PASS.
- [ ] **Step 6: Commit.**

### Task 3: The check itself: real Codex in a container with no network

**Files:**
- Create: `cli/e2e/codexHookTrust.e2e.ts`
- Create: `cli/e2e/codexHookTrust/Containerfile`
- Create: `cli/e2e/codexHookTrust/run.sh`

**Depends on:** none. **Effort:** `high`. **Needs:** the Podman machine `harness` on the builder's Mac. The builder's
Podman turn covers this task's runs as well as V1's (PM): one at a time, never two at once. The implementer uses the
machine only while it holds that turn (start `harness` when the turn begins, stop it when its runs end), runs one
`run.sh` at a time, removes only what its own runs made (by `run.sh`'s exact names), and never starts or stops other
containers or machines. Task 3's runs and V1's never overlap: V1 starts after Task 3 lands.

**The test that must fail first:** this task adds a check and no product code, so it is one commit. Its red: run with
the CLI built from `v0.7.22_cli` (whose `hooks/codex.json` gives each hook an `onFailure`), the `latest` case fails
(Codex 0.174.0 today) and the `0.172.0` case passes. Its green: with this branch's CLI both pass. The implementer
reports both tables (Step 6).

**Interfaces (Produces; Task 4 relies on them):**
- `bash cli/e2e/codexHookTrust/run.sh <docker|podman> <checkout> <bundle folder> <out folder>`: builds the image from
  `<checkout>`, runs the check against the bundle (a folder holding `cli.js`, `notify.mjs`, `inbox.mjs`, as
  `BUNDLE_OUT_DIR=<folder> node build-bundle.mjs` writes it), and leaves in `<out folder>`: `result.json` (vitest's
  JSON reporter) and one folder per Codex install (`0.172.0/`, `latest/`) with `evidence.log`, `daemon.log` and
  `panes/*.txt`. Exit: the container's (vitest's) status; 2 on a usage error. It leaves no container, image or temporary
  folder behind.
- The e2e file reads `CODEX_TRUST_BUNDLE` (the bundle folder), `CODEX_TRUST_CODEX` (Codex install folders, `:`
  separated, each with `bin/codex`) and `CODEX_TRUST_OUT` (the evidence folder). With any unset it collects one skipped
  case whose title names the three variables and `run.sh`, so `npm run test:e2e` passes over it.
- One case per install, titled `<install folder name>: <its codex --version>`, e.g. `0.172.0: codex-cli 0.172.0`,
  `latest: codex-cli 0.174.0`.
- A failed case throws one `Error` whose message is one line: its reasons joined by ` · `, from this fixed set:
  `plugin not set up (<the tally's word>)`, `hooks need review`, `Hook failed`, `no start line in the first request`,
  `no approval dialog`, `no ask at the devices`, `no answer`, `no Stop at the devices`.

**Prior art:** the 2026-12-07 rig, `~/.pm-keep/rigs/codex-trust-podman/scripts/podmanCodex.e2e.ts` (its `fresh`
scenario; evidence in `out/4a`, `4b`, `4c`). Port its config, its TUI driving (`pane`, `snap`, `closeReview`, `prompt`)
and its patterns (`/need(s)? review/i`; `/Hook failed|hook approval required|plugin contents changed/i` in the pane and
`CODEX_HOME/sessions/**/*.jsonl`). Leave its scratch: the other scenarios and build swaps, trust records counted with
this checkout's `pluginTrustRecords` (it would judge another CLI's install by this one's code), process listings, proxy
variables, `claudeVersion`, the firmware copy, and whole rollout lines in evidence.

- [ ] **Step 1: The Containerfile.** `FROM docker.io/library/node:24-bookworm`; apt `tmux zsh procps lsof psmisc git
  ca-certificates` (zsh: `IsolatedDaemon` refuses to start without it; the rest as the rig's image, which ran);
  `npm install --prefix /opt/codex/0.172.0 @openai/codex@0.172.0` and `--prefix /opt/codex/latest @openai/codex@latest`,
  each with `bin/codex` linked to its `node_modules/.bin/codex`, and both `--version`s printed in the build log;
  `COPY package.json package-lock.json /deps/` and `npm ci --no-audit --no-fund` there; `/work` and `/out` owned by
  `node`; `USER node`; `ENV` the three variables (`/bundle`, `/opt/codex/0.172.0:/opt/codex/latest`, `/out`),
  `TMPDIR=/tmp` (a daemon's socket must fit, `e2e/harness/socketRoom.ts`) and `LANG=C.UTF-8`. Its command copies the
  read-only checkout at `/repo` into `/work` (its `cli/` without `cli/node_modules` and `cli/dist`, and
  `devices/harness-device/firmware/version.txt`, which the fake dial reads), links `/deps/node_modules` as
  `/work/cli/node_modules` (a mounted checkout cannot hold the image's Linux packages, and a Mac's would not run here),
  and from `/work/cli` runs
  `npx vitest run --config vitest.e2e.config.ts e2e/codexHookTrust.e2e.ts --reporter=default --reporter=json --outputFile.json=/out/result.json`.
- [ ] **Step 2: `run.sh`.** `set -eu`; check the four arguments (engine `docker` or `podman`, the checkout and bundle
  folders exist) or print usage and exit 2; the out folder is made when missing. Name the image and container
  `codex-hook-trust-$$`. Build with `--no-cache` (so `@latest` is read each run) from a temporary context holding the
  Containerfile and the checkout's `cli/package.json` and `cli/package-lock.json` (small: Podman on a Mac sends the
  whole context into its machine). Run with
  `--network none`, `-v <checkout>:/repo:ro`, `-v <bundle>:/bundle:ro`; keep its status; copy `/out/.` into the out
  folder with `<engine> cp` (no bind mount to write through, so no uid mismatch on either engine); a `trap` removes the
  container, the image and the context, each by its exact name. Comments say why each choice. Check:
  `shellcheck cli/e2e/codexHookTrust/run.sh` clean.
- [ ] **Step 3: The e2e file, set-up per case.** Header comment: what it proves and why (#4782: Codex 0.173 hashed
  `onFailure` and refused every hook for six days, unseen by the fake engines), how it runs (`run.sh`, the workflow),
  and that the nightly and PR CI leave it out. Each case, in its own `CODEX_TRUST_OUT/<install>/`:
  - first, a TCP connect to `1.1.1.1:443` must fail within 5 s, else the case fails with `the container reaches the
    network; run it through run.sh (--network none)`; the evidence names the error code. In the case, not a
    `beforeAll`: vitest reports a failed hook's cases as skipped, and its JSON keeps no reason;
  - the stub: `startStub({ startup: 'as-server', script })`; `script` answers `{ text: 'Stub answer' }` once a
    `*_call_output` follows the last message of the person's, else `{ call: 'exec_command', args: { cmd: 'touch
    hook-trust-probe', sandbox_permissions: 'require_escalated', … } }`: the command asked to run outside Codex's
    sandbox, which under `on-request` Codex asks the person about;
  - `IsolatedDaemon.create({ scriptPath: join(CODEX_TRUST_BUNDLE, 'cli.js'), env: { CABLE_DISABLE: 'false' } })`; its
    `bin/codex` replaced by `#!/bin/sh` `exec <install>/bin/codex "$@"`;
  - before the daemon starts, `CODEX_HOME/config.toml` as the rig wrote it (stub provider and `chatgpt_base_url`,
    `model = "stub-model"`, update check, analytics, web search and the rig's features off, `plugins = true`, the work
    folder trusted, Codex's own app-server daemon on, `daemon_auto_start`) but with `approval_policy = "on-request"`
    and `sandbox_mode = "workspace-write"`: Codex asks before the escalated `touch`, so the plugin's
    `PermissionRequest` hook runs, and once approved the command runs outside the sandbox, which so never needs to
    start in an unprivileged container. Not `untrusted`: current Codex refuses every command on it, `codex plugin
    marketplace add` too ("no longer supported"); `auth.json` `{ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-dummy-not-a-key' }`;
  - the fake dial: `dials.json`, `HARNESSD_TEST_DIAL_PORT`, `new Desk(file)`, `d.start()`, `desk.plug('E2E-A', 'e2:e0:00:00:00:0a')`,
    wait for `agents.end` (45 s);
  - `$HOME/.local/bin/harness`: `exec <node> <bundle>/cli.js "$@"`, as the installer writes the launcher the plugin's
    hooks call. Everything else (marketplace, `plugin add`, trust records) is the daemon's own;
  - wait for `[device] codex plugin · codex · set up` in `d.log()` (3 min); a `failed`, `untrusted`, `skipped` or
    `left` line for `codex` ends the case at once with `plugin not set up (<word>)`;
  - the expected start line, the bundle's own: run `<bundle>/cli.js device codex start` with stdin `{"cwd": <work>}`
    under the TUI's environment, until it prints its JSON (60 s); take its `additionalContext` (this checkout's
    `DIAL_START_LINE` could differ from an older CLI's). Nothing printed: `no start line in the first request`.
- [ ] **Step 4: The e2e file, the turn.** Open `codex` in a private tmux server (its own socket under `/tmp`, never
  the daemon's server: a Codex in a Harness pane is Harness's agent, and its ask is dropped), 200x50, with the daemon's
  environment minus `TMUX*`, `PATH=<install>/bin:$HOME/.local/bin:<the daemon's PATH>`, `TERM=xterm-256color`; wait for
  its composer (`/Ask Codex|›/`, 90 s). Then:
  - **review**: a hook review dialog at any point is snapped (`panes/review-<n>.txt`), closed with Escape (nothing
    approved) and counted; any: `hooks need review`;
  - **prompt** `hook trust probe` until the stub's first request arrives (the rig's `prompt`, 10 tries);
  - **start**: that request's input holds the expected line, else `no start line in the first request`;
  - **asked**: Codex's approval dialog for `touch hook-trust-probe` shows (60 s; the implementer finds its words on
    both versions and snaps `panes/approval.txt`; none: `no approval dialog`); `[observed] waiting prompt · shown` in
    `d.log()` within 30 s of it (the plugin's hook runs before the dialog shows, `needs-you-right-design.md` Part 7),
    else `no ask at the devices`; then approve (the key confirmed on both versions; the command runs in the container's
    work folder);
  - **answer**: `Stub answer` in the pane (60 s), else `no answer`;
  - **Stop**: a line matching `/\[device\] nudge · codex · /` after the prompt (60 s), else `no Stop at the devices`;
  - watch 20 s more for a review dialog; then `Hook failed` when the hook-failure pattern is in the pane or in a rollout
    line (counts only in evidence).
  Evidence lines (ISO time, as the rig's): network check, the bundle's `--version` (a bundle built from source reports
  its package's version, 0.0.1: the summary's `CLI under test` names the ref), the plugin's line, the TUI's version,
  each dialog with its pane file, each hook's line or `none within N s`, failure counts, the verdict, written before
  clean-up. On every exit: `daemon.log` written, the tmux server killed, Codex's own app-server daemon (it outlives the
  TUI) ended by its path under the case's own Codex home, the desk, daemon and stub closed; a failed clean-up adds a
  `clean-up failed` line and fails the case. Reasons are collected and the case throws once at the end; only a step
  the rest cannot run without (daemon, plugin, TUI, the first request) throws at once. Case timeout 10 min.
- [ ] **Step 5: Unconfigured run.** `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/codexHookTrust.e2e.ts`
  with none of the three variables. Expected: 1 skipped, exit 0.
- [ ] **Step 6: Red, then green, with Podman.** Verification V1's commands on the implementer's worktree, but the
  result script (Task 4's): `v0.7.22_cli`'s bundle: `run.sh` exits 1, `0.172.0` passed and `latest` failed with at
  least `hooks need review` and `no Stop at the devices`; this worktree's bundle: exit 0, both passed, and each
  `evidence.log` shows the three hooks' lines (the start line in the first request, the asked and Stop lines at the
  devices). Only while holding the Podman turn; `podman machine stop harness` after, and the turn goes back to the
  builder. Report both runs' case lines (vitest's output).
- [ ] **Step 7: Commit** the three files (one commit: a check, no product code).

### Task 4: The workflow and each version's result

**Files:**
- Create: `.github/workflows/codex-hook-trust.yml`
- Create: `scripts/codex-hook-trust-result.py`
- Create: `scripts/tests/test_codex_hook_trust.py`
- Modify: `.github/workflows/ci.yml` (the `plan` job's `Validate the integration workflows` list, ~line 119-124)

**Depends on:** Task 2 (`CLI_STEP`). **Effort:** `high`.

**Interfaces:**
- Consumes: `CLI_STEP` from `scripts/ci-health.py` (Task 2); `run.sh`'s arguments, the case titles and the one-line
  failure message (Task 3's Interfaces, fixed here, so this task does not wait for Task 3).
- Produces: `python3 scripts/codex-hook-trust-result.py <result.json> --cli <ref>`: prints Markdown to stdout, exit 0
  only when at least one case ran and every case passed.

- [ ] **Step 1: Write the failing tests** in `scripts/tests/test_codex_hook_trust.py`. Result script tests write a
  vitest JSON fixture (`numTotalTests`, `numPassedTests`, `testResults[].assertionResults[]` with `title`, `status`,
  `failureMessages`; `testResults[].message` for a file that failed to load) to a temporary folder and run the script
  with `subprocess.run([sys.executable, SCRIPT, path, "--cli", "v0.7.27_cli"])`. Workflow tests read the workflow and
  `ci.yml` as text, with `jobs`, `steps` (from `test_cli_e2e_workflow`) and `step` (from `test_pr_e2e_jobs`).

```python
def test_every_case_passed_is_green_and_names_each_version(self):
    out = self.result([case("0.172.0: codex-cli 0.172.0", "passed"), case("latest: codex-cli 0.174.0", "passed")])
    self.assertEqual(out.returncode, 0)
    self.assertIn("CLI under test: `v0.7.27_cli`", out.stdout)
    self.assertIn("| 0.172.0: codex-cli 0.172.0 | passed |", out.stdout)
    self.assertIn("| latest: codex-cli 0.174.0 | passed |", out.stdout)

def test_a_failed_case_is_red_with_its_reasons(self):
    failed = case("latest: codex-cli 0.175.0", "failed",
                  ["Error: hooks need review · no Stop at the devices\n    at /work/cli/e2e/codexHookTrust.e2e.ts:1:1"])
    out = self.result([case("0.172.0: codex-cli 0.172.0", "passed"), failed])
    self.assertEqual(out.returncode, 1)
    self.assertIn("| latest: codex-cli 0.175.0 | failed: hooks need review · no Stop at the devices |", out.stdout)
    self.assertNotIn("codexHookTrust.e2e.ts:1:1", out.stdout)

def test_the_workflow_runs_by_hand_and_weekly_and_only_reads(self):
    text = WORKFLOW.read_text()
    for line in ("  workflow_dispatch:\n", "      cli_ref:\n", "    - cron: '41 3 * * 1'\n",
                 "permissions:\n  contents: read\n", "    runs-on: ubuntu-24.04\n"):
        self.assertIn(line, text)
    self.assertEqual(list(jobs(text)), ["trust"])
    self.assertRegex(jobs(text)["trust"], r"(?m)^    timeout-minutes: \d+$")
    for absent in ("secrets.", ": write", "gh issue", "gh pr", "git push", "pull_request"):
        self.assertNotIn(absent, text)

def test_ci_health_reads_the_cli_from_the_build_steps_name(self):
    self.assertIn(f"      - name: {ci_health.CLI_STEP}${{{{ steps.ref.outputs.ref }}}}\n", WORKFLOW.read_text())

def test_plan_lints_the_workflow(self):
    lint = step(jobs(CI.read_text())["plan"], "Validate the integration workflows")
    self.assertIn(".github/workflows/codex-hook-trust.yml", lint)
```

  And, by their assertions:
  - `test_a_skipped_case_fails`: row `| … | skipped |`, return code 1.
  - `test_no_case_fails`: no `assertionResults`, file message `SyntaxError: x\n…`: `No case ran: SyntaxError: x`, 1.
  - `test_no_result_file_fails`: a missing path: `No result: the check did not finish; see the run's log.`, 1.
  - `test_the_schedule_tests_the_newest_cli_release`: the `Pick the CLI under test` step holds
    `git ls-remote --tags --refs`, `'v*_cli'`, `^v[0-9]+\.[0-9]+\.[0-9]+_cli$`, `sort -V`, `>> "$GITHUB_OUTPUT"`.
  - `test_cli_ref_reaches_the_shell_only_through_env`: no `${{ inputs.cli_ref }}` or `${{ steps.ref.outputs.ref }}` in
    any `run:` block; the ref step reads `CLI_REF` from `env` and refuses `-*`, `*..*` and any other character.
  - `test_it_runs_the_check_with_no_network_and_keeps_the_evidence`: the job holds
    `bash cli/e2e/codexHookTrust/run.sh docker "$GITHUB_WORKSPACE" "$RUNNER_TEMP/bundle" "$RUNNER_TEMP/codex-hook-trust"`;
    the `Each Codex version's result` step has `if: ${{ !cancelled() }}`, runs
    `scripts/codex-hook-trust-result.py "$RUNNER_TEMP/codex-hook-trust/result.json"` into `tee -a "$GITHUB_STEP_SUMMARY"`;
    the `actions/upload-artifact@v4` step has `if: ${{ !cancelled() }}`, path `${{ runner.temp }}/codex-hook-trust/`,
    `retention-days: 14`.
  - `test_a_run_with_no_verdict_fails_its_result_step`: the result step's script, run with the shell GitHub would use
    for this workflow (`bash -e` unless its `defaults` name `bash`), on a skipped case: non-zero, and the row in the
    summary.

- [ ] **Step 2: Run them to see them fail.** `python3 -m unittest discover -s scripts/tests -p 'test_codex_hook_trust.py'`
  Expected: FAIL (no workflow file, no result script).
- [ ] **Step 3: Commit the red tests.**
- [ ] **Step 4: The result script.** `argparse`: the result path and `--cli`. Prints `CLI under test: \`<ref>\``, then
  a `| Codex | Result |` table, one row per case in file order: `passed`, `skipped`, or `failed: <reasons>` (the first
  line of the first failure message, a leading `<Name>Error: ` removed). With no case: `No case ran: <first line of the
  file's message>`. No file, or one that is not JSON: `No result: the check did not finish; see the run's log.` Exit 0
  only when `numTotalTests > 0` and every case passed.
- [ ] **Step 5: The workflow.** A header comment: why (#4782, #4853), what it runs, that it writes nothing outside its
  run, and how to run it by hand. `name: Codex hook trust`; `on: schedule: - cron: '41 3 * * 1'` (Mondays 03:41 UTC:
  off the hour, away from the nightly's 06:17 and CI health's :43, early in the week's release hours) and
  `workflow_dispatch` with `cli_ref` (string, default `''`, description: the tag, branch or commit to build the CLI and
  its plugin from; empty: this run's own); `permissions: contents: read`; `concurrency: group: codex-hook-trust,
  cancel-in-progress: false` (one at a time); `env: CLI_NODE_VERSION: 24.22.2` (the runtime the CLI ships on, as in
  `cli-e2e.yml`); `defaults: run: shell: bash` (named, bash runs with pipefail; GitHub's unnamed default, `bash -e`,
  gives a pipeline its last command's exit). One job `trust`, `name: Codex hook trust`, `ubuntu-24.04`,
  `timeout-minutes: 40`. A named step has `name:` as its first key (the tests' `step()` finds it so); no `${{ }}`
  inside a `run:` block, every value through `env`:
  1. `actions/checkout@v7` (`persist-credentials: false`; the repository is public, and nothing here pushes).
  2. `Pick the CLI under test` (`id: ref`, env `EVENT`, `CLI_REF`): `schedule`: the highest tag of
     `git ls-remote --tags --refs origin 'v*_cli'` that matches `^v[0-9]+\.[0-9]+\.[0-9]+_cli$`, by `sort -V`;
     `CLI_REF` given: refused unless it matches `[A-Za-z0-9._/-]`, does not start with `-` and holds no `..`, else
     itself; else the run's own: `ref=<GITHUB_REF_NAME>@<first 10 of GITHUB_SHA>`, `own=true`. An empty result fails
     with `::error::`. Outputs `ref` and `own`.
  3. `actions/checkout@v7` with `if: steps.ref.outputs.own != 'true'`, `ref: ${{ steps.ref.outputs.ref }}`,
     `path: under-test`, `persist-credentials: false`.
  4. `actions/setup-node@v7` (`CLI_NODE_VERSION`, npm cache on `cli/package-lock.json`).
  5. `name: Build the CLI at ${{ steps.ref.outputs.ref }}` (CI health reads the ref from this name): in `cli` or
     `under-test/cli`, `bash scripts/npm-bounded.sh <that folder> 180 ci --no-audit --no-fund`, then
     `BUNDLE_OUT_DIR="$RUNNER_TEMP/bundle" node build-bundle.mjs`.
  6. `Real Codex against the plugin, with no network` (`timeout-minutes: 25`): the `run.sh docker` line above.
  7. `Each Codex version's result` (`if: ${{ !cancelled() }}`, env `REF`): the result script `--cli "$REF"` piped to
     `tee -a "$GITHUB_STEP_SUMMARY"` (pipefail, from the named shell, keeps its exit).
  8. `actions/upload-artifact@v4`, `if: ${{ !cancelled() }}`, name `codex-hook-trust`, path
     `${{ runner.temp }}/codex-hook-trust/`, `if-no-files-found: ignore`, `retention-days: 14` (two weekly runs).
- [ ] **Step 6: actionlint's list.** Add `.github/workflows/codex-hook-trust.yml` to the `plan` job's list in `ci.yml`.
- [ ] **Step 7: Run the tests and the linters.**
  `python3 -m unittest discover -s scripts/tests -p 'test_codex_hook_trust.py'` and `-p 'test_pr_e2e_jobs.py'`:
  PASS. `GOTOOLCHAIN=go1.26.8 go run github.com/rhysd/actionlint/cmd/actionlint@v1.7.12 .github/workflows/codex-hook-trust.yml .github/workflows/ci.yml`:
  no output. The ref step's pipeline run by hand in the checkout prints `v0.7.27_cli` (today's newest).
- [ ] **Step 8: Commit.**

### Task 5: Docs

**Files:**
- Modify: `docs/validation-and-release.md`

**Depends on:** none. **Effort:** `medium`. **Test:** none (docs; one commit).

- [ ] **Step 1: Write.**
  - "What PR CI does not run": a row. Check: Codex hook trust, real Codex from npm (0.172.0 and the latest) against
    the Harness Codex plugin as Harness installs it, in a container with no network (`cli/e2e/codexHookTrust.e2e.ts`).
    Where: weekly on the newest CLI release (Mondays 03:41 UTC), and **Actions → Codex hook trust → Run workflow**.
    When: a change to the plugin's Codex hooks (`plugins/harness-device/hooks/codex*`) or to how Harness installs or
    trusts them (`cli/src/devices/codexPlugin.ts`, `codexPluginTrust.ts`, `cli/src/cable/dialCodexPluginSetup.ts`),
    and after a Codex release: one run on the branch (`cli_ref` empty tests the branch; a tag tests that release). On
    a Mac with Podman: `BUNDLE_OUT_DIR=<bundle> node build-bundle.mjs` in `cli/`, then
    `bash cli/e2e/codexHookTrust/run.sh podman <checkout> <bundle> <out>`. Its summary names each Codex version's
    result.
  - The `linux-e2e` row (~line 101): among the files it leaves out, `codexHookTrust.e2e.ts` (its own workflow).
  - The CI health paragraph (~line 780): it also shows the latest completed scheduled Codex hook trust run: its
    conclusion, age, the CLI it tested and its link (runs by hand stay in Actions only; before the first scheduled run
    it says so).
- [ ] **Step 2: Commit.**

---

## Verification

Testers run these on the final head (docs/joining.md phase 4). The plan names no other end-to-end check: the branch
changes no product code.

**V1. Red then green with Podman, on the builder's Mac** (one tester; no backend, account or secret). The builder's
Podman turn covers Task 3's runs and this one, one at a time, never two at once: V1 starts after Task 3 lands, so it
never overlaps Task 3's runs, and nothing else uses the `harness` machine meanwhile. The tester uses the machine only
while it holds the turn, runs only the commands below, and never starts or stops other containers or machines. The
machine is stopped after V1 (the last command but one). From the tester's worktree `W` at the head, with
`S` a folder in its scratchpad:

```bash
W=<tester worktree at the head>; S=<scratchpad>/cht; mkdir -p "$S"
# The CLI from v0.7.22_cli (its codex.json gives each hook an onFailure) and from the head
git -C "$W" worktree add --detach "$S/v0.7.22" v0.7.22_cli
(cd "$S/v0.7.22/cli" && npm ci --no-audit --no-fund && BUNDLE_OUT_DIR="$S/bundle-v0.7.22" node build-bundle.mjs)
(cd "$W/cli" && BUNDLE_OUT_DIR="$S/bundle-head" node build-bundle.mjs)
podman machine start harness
bash "$W/cli/e2e/codexHookTrust/run.sh" podman "$W" "$S/bundle-v0.7.22" "$S/out-v0.7.22"; echo "exit $?"
python3 "$W/scripts/codex-hook-trust-result.py" "$S/out-v0.7.22/result.json" --cli v0.7.22_cli; echo "exit $?"
bash "$W/cli/e2e/codexHookTrust/run.sh" podman "$W" "$S/bundle-head" "$S/out-head"; echo "exit $?"
python3 "$W/scripts/codex-hook-trust-result.py" "$S/out-head/result.json" \
  --cli "chore/4853-codex-hook-trust-workflow@$(git -C "$W" rev-parse --short=10 HEAD)"; echo "exit $?"
podman machine stop harness
git -C "$W" worktree remove --force "$S/v0.7.22"
```

What a person sees: the `v0.7.22_cli` run exits 1 twice, and its table reads `| 0.172.0: codex-cli 0.172.0 | passed |`
and `| latest: codex-cli 0.174.0 | failed: hooks need review · … · no Stop at the devices |` (the reasons of
`out-v0.7.22/latest/evidence.log`, whose panes show Codex's review dialog and "Hook failed … plugin contents changed;
hook approval required"). The head's run exits 0 twice with both rows `passed`; each `out-head/*/evidence.log` shows
the start line in the first request, `[observed] waiting prompt · shown`, `[device] nudge · codex · …`, no review
dialog and 0 hook failures. `podman ps -a` and `podman images` show nothing named `codex-hook-trust-*` after. Both
tables and exit codes go into the PR body.

**V2. After the merge, on GitHub** (two dispatches on `main`, one at a time, only when the PM says no other e2e runs;
the builder asks for that turn):

```bash
gh workflow run codex-hook-trust.yml --ref main
gh run list --workflow codex-hook-trust.yml --branch main --event workflow_dispatch --json databaseId,headSha,createdAt
gh run watch <id> --exit-status          # in the background
# once it ends:
gh workflow run codex-hook-trust.yml --ref main -f cli_ref=v0.7.22_cli
```

What a person sees: the first run green, its summary `CLI under test: \`main@<sha>\`` and both rows `passed`; the second
red, `CLI under test: \`v0.7.22_cli\``, `0.172.0` passed and `latest` failed with its reasons. Each run's
`codex-hook-trust` artifact holds `result.json` and each version's evidence. The run links and both tables go on #4853.

**V3. CI health, after the merge:** CI health shows only scheduled runs, so V2's dispatches never show there. Before
the first Monday after the merge, the next hourly **CI health** run's summary says `No scheduled Codex hook trust run
yet.` and `ci-health.json` has `last_codex_hook_trust: null`. After the first scheduled run (Monday 03:41 UTC), the
summary has the `Last scheduled [Codex hook trust](…)` line with its conclusion, age and CLI (the newest `v*_cli` tag),
and `ci-health.json` its `last_codex_hook_trust`. Read-only; no run started for it.

**PR CI** (no extra run): `plan` lints the new workflow; `process-checks` runs the new and changed `scripts/tests`;
the CLI suite runs for `cli/`; `linux-e2e` runs only its canary (`cli/vitest.e2e.ci.config.ts` changed), never the new
file.

**What PR CI does not run, in this branch's area:** none. The branch adds a check and changes no product code, so
neither the full CLI e2e suite nor any other listed check applies.

**Local gates:** none (`python3 scripts/local-checks.py --list` on every path above prints `{}`).
