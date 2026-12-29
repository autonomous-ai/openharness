# Codex hook trust on a real Codex, by hand and weekly (#4853)

## Why

On 2026-12-02 Codex 0.173 started hashing a hook field Harness set (`onFailure`). From then on Codex refused every hook of
the Harness Codex plugin ("hooks need review", "plugin contents changed; hook approval required"), and nobody noticed for
six days (#4782). The unit tests and the e2e suite use a fake `codex`, so they cannot see a change in how a real Codex hashes
or trusts a plugin's hooks. A check against a real Codex, on GitHub, with no Mac and no account, catches the next such
change within a week, or on the day someone runs it by hand.

## Goals

- A GitHub workflow, `workflow_dispatch` plus a weekly schedule, that installs real Codex from npm in a Linux container
  (the pinned 0.172.0, the last before the change, and `@openai/codex@latest`) and the Harness Codex plugin the way
  Harness installs it, then fails when:
  - Codex shows a "hooks need review" dialog or reports a hook failed (pane or rollout), or
  - the plugin's Stop or asked hook does not reach the devices process, or its SessionStart (start) hook's line does not
    reach the model.
- Red then green evidence: the plugin from CLI 0.7.22 (`v0.7.22_cli`, with `onFailure`) fails on the latest Codex
  (0.173 or later); the plugin on `main` passes on both.

## Non-goals and anti-goals

- Not on pull requests or in the nightly suite: it is a heavy check (an image build, real Codex TUIs). The new e2e file is
  excluded from PR CI's linux-e2e (`LINUX_E2E_NEVER` in `scripts/ci-plan.py`) and from the nightly config
  (`cli/vitest.e2e.ci.config.ts`), as `cli/e2e/agentBrowserPodman.e2e.ts` is.
- No real account, no production backend, no secret: a stub model on 127.0.0.1, a dummy API key, a fake dial.
- No network for Codex during the check: the container runs with `--network none` after the image is built.
- The workflow writes nothing outside its own run (no issue, no comment, no push). A red run reaches people through the
  CI health report (below), not through anything the workflow writes.
- No change to the product's plugin install or trust code.

## Approaches

- **A (chosen by the PM): a new workflow** `.github/workflows/codex-hook-trust.yml` on `ubuntu-24.04`. It builds an
  image from a Containerfile in the repo (Node 24, tmux, the CLI's dependencies, Codex 0.172.0 and `@latest` from npm),
  then runs a container with `--network none` that runs one new e2e file per Codex version.
- B: a job in `cli-e2e.yml`, as `agent-browser-podman` is. Rejected: that workflow runs daily; a weekly job there needs
  its schedule told apart in an already large workflow.
- C: on the runner with no container, the network cut with `unshare`. Rejected: the request is a container, and the
  runner's own tools would leak into what is tested.

## Design

- **Workflow** `codex-hook-trust.yml`: triggers `workflow_dispatch` (input `cli_ref`: the ref the CLI bundle and its
  plugin are built from; empty means the run's own ref) and `schedule` weekly. The scheduled run tests the newest
  released CLI, the latest `v*_cli` tag (what people run: a red there means people's Codex hooks are refused); a run by
  hand tests its own ref, or `cli_ref` when given (PM). One job, `timeout-minutes` bounded. Steps:
  check out the run's ref (the test and its harness), build the CLI bundle (`cli/build-bundle.mjs`) from `cli_ref` (a
  second checkout when it differs), build the image (Docker on the runner; Podman runs the same Containerfile
  locally), record the Codex versions in the step summary, and the result of each version there (PM): which Codex version is red and which green, so a reader sees at once that a red came with a Codex change, run the container with `--network none` and the checkout
  mounted, upload the evidence (log, panes, daemon log) as an artifact, and fail unless every case passed with none
  skipped (as `agent-browser-podman` checks its result JSON).
- **Image** (Containerfile, e.g. `cli/e2e/codexHookTrust/Containerfile`): `node:24-bookworm`, `tmux`, `procps`, `git`;
  `@openai/codex@0.172.0` and `@openai/codex@latest` each in its own prefix; the CLI's `npm ci`. The resolved latest
  version is printed and recorded.
- **Test** `cli/e2e/codexHookTrust.e2e.ts`, built on the 2026-12-07 rig: per Codex version, one `IsolatedDaemon` from the
  bundle under test with a fake dial (`Desk`) and its `codex` on PATH, the eval's stub model
  (`cli/evals/dial-skill/lib/codexStub.ts`) on 127.0.0.1, a Codex `config.toml` pointing at the stub with a dummy key.
  It waits for the daemon to install and trust the plugin (its own install path, nothing set up by the test), opens a
  real Codex TUI in a private tmux server, and runs one turn:
  - **start**: the SessionStart hook's line reaches the model's first request (the start hook asks no daemon, so no
    devices line can show it; its line in the request shows the hook ran and Codex used its output, PM);
  - **asked**: the stub answers with a shell command under an approval policy that asks, so Codex runs the plugin's
    PermissionRequest hook; the devices log shows the ask;
  - **Stop**: the devices log shows the Stop (`[device] nudge · codex`);
  - no "hooks need review" dialog and no "Hook failed" over the session (pane and rollouts), watched for a bound time.
  Evidence lines carry no hash values and no content beyond the stub's fixed words.
- **Pre-merge evidence** (PM): the same Containerfile and test run with Podman on the builder's Mac (the PM gave the
  Podman turn; the Podman machine is stopped after): red with `cli_ref = v0.7.22_cli` on the latest Codex (0.172 green),
  green on the branch for both versions. **Post-merge**: two dispatches on `main`, one at a time and only when the PM
  says no other e2e runs: default (green) and `cli_ref = v0.7.22_cli` (red); results on #4853.
- **CI health** (PM): `scripts/ci-health.py` reports the latest completed scheduled run of `codex-hook-trust.yml` (PM: a run by hand, such as the red
  evidence run, stays in Actions only) (its
  conclusion, its age, the ref it tested and its link), with a test in `scripts/tests/`, so a red or a stale weekly run
  shows where the team already looks. Today it reads only `ci.yml` and `cli-e2e.yml`.
- **Docs**: `docs/validation-and-release.md` names the workflow in "What PR CI does not run" (when to run it by hand).

## Left to the builder

- The weekly cron time (off the hour, outside the nightly's).
- How the asked hook is made to fire (approval policy and stub step), and the exact devices log line each hook is read by.
- Bounds: waits and the job's timeout.
