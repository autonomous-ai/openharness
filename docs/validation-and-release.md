# Validation and release

The release clock starts at the user's request, not at the tag. The October 2
[audit](performance/2026-10-02-release-process-audit.md) found repeated full suites,
baseline investigations, local environment failures, and waiting before publishing.
Keep a short validation plan and reuse its evidence through merge and release.

## In short

The rules AGENTS.md carried until 2026-11-11; the sections below have the details.

- Time the request through completion: implementation, validation, merge, publication and waiting, each apart.
- Pick the checks before starting them: affected tests and integration checks, full suites for broad changes, run
  together within the machine's capacity. No second full local suite after equivalent CI passed.
- Reuse evidence only for the source and environment it covers (pass the prior receipt with `--reuse`). A squash with
  the same tree keeps it; conflicts, dependencies or relevant code changes do not.
- A documented, unchanged failure needs no new baseline. New failures need investigation. Never call an incomplete or
  failed suite passing, and never skip a required check to save time.
- PR CI runs the Linux unit checks of changed components, and of each suite that reads a changed file (`PR_READS`); the
  one required check is `ci/required`. Push work in progress as a draft; mark it ready, then keep the head stable while
  CI and review run. Review independently of implementation. Base the branch on current `main`.
- Never start extra runs: no manual CI run beside the automatic one, no pushes to retrigger. Read the failure, fix it,
  push once. Rerun only a [recorded flaky test](#recorded-flaky-tests), or the failed `process-checks` job after the PR
  body gains the missing receipts (below): that rerun reads the new body and runs no test again.
- Checks PR CI does not run are yours when you touch their area: the CLI coverage gates (`npm run test:core`,
  `test:harnessd`, `test:resume`, `test:orchestrator`, `test:sharing`, `test:remote-viewers`, `test:portability`,
  `test:local-models`), serial and PTY specs, and Desktop tests on macOS for macOS code. Run them with
  `python3 scripts/local-checks.py --run` from a clean tree at the final commit: it runs the ones your paths need and
  prints their receipts; paste its output into the PR body. CI reads the body live, so after adding a receipt to an
  open PR rerun the failed jobs of its head's run (`gh run rerun <run-id> --failed`: `process-checks` and
  `ci/required`): no close and reopen, no new push. A receipt counts only for the head it names, and only when it
  matches the one the rendered PR page shows: its only receipt block, at the top level of the body (not
  inside `<details>`). `make merge-pr` reads it there again before the merge, so keep it in the body. A refusal
  names each check and why: missing, for another head, malformed, duplicate or not shown. A receipt for a check
  the validator does not know yet (a PR that adds one, checked by `main`'s code) is ignored in one line and never
  stands in for a required check. `test:core`
  (`cli-core`, macOS only) covers every file the
  core loads (`cli/src/architecture.coreFiles.txt`) and runs the specs in `cli/src/architecture.coreSpecs.txt`
  (regenerate: `npx tsx scripts/gen-core-specs.ts` in `cli/`); each file is at 100% or at most at its uncovered counts
  in `cli/coverage-baseline.core.json`, which only shrinks. The CLI checks run on a Node inside `cli/package.json`'s
  `engines.node` (CI tests 24, its `CLI_NODE_VERSION`), and `--run` refuses any other. Put that Node's `bin` first on
  PATH and add tmux's folder after it, never before: a Homebrew Node in that folder would otherwise run `npm` and
  `npx`. Check with `node -v` under the same PATH.
- Heavy workflows (OS images, VM tests, the full CLI end to end) run only by hand, once, when the change needs them; report the
  run link. The account runs at most 20 jobs at once, 5 on macOS: never several heavy workflows together.
- Merge by hand with `make merge-pr ARGS="N --reviewed-head SHA --reviewed-base SHA --merge"`, run in the merge clone
  from a clean checkout of `origin/main` with the PR's head fetched (`git fetch origin main pull/N/head`,
  `git checkout --detach origin/main`). No `--queue`, no
  `--run/--scope`. Never replay an uncertain merge; inspect the PR. If `make merge-pr` refuses only because `main`
  moved and says the direct path is clear for main's current commit (status line `clear: <path>`), and the required
  checks are green on the head and GitHub shows the PR mergeable with no conflict and no unresolved review
  conversation, merge with the command its answer gives: it checks `main` just before it merges with
  `gh pr merge <PR> --repo <owner/repo> --squash --match-head-commit <head>`. Never add `--admin`; if `gh pr merge`
  refuses, run the helper again. If it names files `main` changed
  too, **Update branch**: CI reruns the affected checks. On a conflict, integrate `main`, review the combined change, rerun only the
  affected checks, and finish the authorized merge without asking again. A PR that changes `.github/workflows/` or
  `.github/actions/` is refused by `make merge-pr` and merged by hand after its two security reviews
  ([pm.md](joining/pm.md)).
- Once required checks pass, do the authorized merge or release without another validation cycle, then verify the
  published versions and checksums. A release failure is a code failure: fix it and cut the next version; never move a
  published tag.
- For an authorized Desktop release, start `make release-desktop ARGS="--prepare"` from the final pushed branch beside
  validation and review; publish only after checks pass. Its `--wait` receipt is the artifact verification.
- An authorized Harness Device release is `make release-device ARGS="--notes-file f.md"`, the notes written for people;
  `ARGS="--prepare"` builds, signs and checks `main`'s tip and publishes nothing
  ([device-app/RELEASE.md](../device-app/RELEASE.md)).

## Select the checks once

| Change | Required scope |
| --- | --- |
| Documentation or static artwork | Relevant links/schema/assets, visual inspection when the result is visual |
| Isolated CLI behavior | Typecheck, affected unit tests, relevant integration/real-engine tests |
| Isolated desktop behavior | Analyze changed Dart code, affected widget/unit tests, native/browser check for the surfaces changed |
| Shared state, authentication, protocol, dependencies, or unclear impact | Full suite for each affected component, plus relevant integration/platform checks |
| Packaging, signing, updater, or release workflow | Script/workflow checks and artifact/manifest contract checks; use a test publication when publication behavior changes |

This is an impact assessment, not a file-extension bypass. A small deletion change
can require real disposable worktrees and lifecycle tests. A resource label change
does not require retesting every unrelated engine. Keep required coverage gates.
An unavailable native engine or platform is an unverified row, never a passing one.

Use the pinned toolchain and lockfile. Check free disk space before installing,
compiling, or starting a broad suite. Do not clean other sessions' files to make room.
Run independent checks concurrently, with enough capacity for their workers;
two commands each spawning every CPU is not useful parallelism.

## PR CI

PR CI is deliberately fast. Each changed component runs its own Linux suite, and a changed file another suite reads
(`PR_READS` in `scripts/ci-plan.py`, each inside the broader `DEPENDS` that reuse checks) runs that suite too: #4033 changed a CLI file Desktop's
tests read, ran the CLI's suite only, and turned main's Desktop CI red. The table lists each directory's own check; the
broad reads on top: `companions` and `pty` import the CLI's code, so a `cli/` change runs them (about a minute each,
beside the CLI's own suite); the CLI reads `pty/`, `tui/` and `store/`, Desktop reads `store/` and `docs/images/`, `os-checks` reads
`term/` and `tui/`, and `store-checks` reads `store/agents/`, `store/viewers/` and the rest of `store/tools/`:

| Changed directory | PR check | Typical time |
| --- | --- | --- |
| `cli/`, `tests/`, `plugins/harness-device-vscode/` (the CLI's build carries it and its Vitest runs its tests), `plugins/harness-device-orca/` (the CLI's build carries it), `plugins/harness-device/`, `plugins/harness/` and `.claude-plugin/marketplace.json` (the CLI's build carries them as Claude Code's marketplace) | `cli-typecheck` and `cli-tests` (default Vitest suite, five shards) | about 8 min |
| `desktop/` | `desktop-tests` (VM suite, six Linux shards; the first also runs `flutter analyze` and, after its tests, checks the changed Dart files are formatted by the pinned Flutter's `dart format`, every Dart file when the Flutter pin, a `pubspec.yaml` or an `analysis_options.yaml` changes (`scripts/check-dart-format.py`)); a change to a desktop file the phone's tests read (`PR_READS` in `scripts/ci-plan.py`) also runs `mobile-checks` | 5–7 min |
| `tui/`, `term/` (the TUI builds on it) | `tui-test` (`cargo test`) | a few minutes |
| `pty/`, `term/`, `tui/vendor/`, `cli/` (the ptyhost contract imports the CLI's code) | `pty-checks` (`cargo test` for `term` and `pty`, then the ptyhost terminal contract against the built host) | a few minutes |
| `device-app/`, and `release-device.yml`, `release-desktop.yml` or the Windows signing action (its release tests read all three) | `device-app-checks` (the release scripts' tests against temp Git repositories and fake `gcloud`, `curl` and `gh`, then the UI's typecheck, Vitest and bundle, then `cargo test` with Tauri's Linux packages, then the X11 source of the app in front, live under Xvfb; on Windows, `cargo test --lib`; the macOS code is not compiled) | a few minutes |
| `backend/` | `backend-desk` (the backend unit suite, `npm test` in `backend/`) and `backend-integration` (the backend integration suite, `npm run test:integration`, four shards) | unit about 1–2 min; integration about 5 min |
| `companions/`, `website/`, `os/`, `provider/`, `mobile/`, `daemons/` | that component's one check (`mobile-checks` runs in two shards; the first, after its tests, also checks the changed Dart files' format the same way) | 1–4 min; `mobile-checks` about 6–8 |
| `server.json`, `glama.json`, `.cursor-plugin/marketplace.json`, `.claude-plugin/marketplace.json`, `plugins/harness/`'s manifests, MCP server files, logo and skill, and the CLI's MCP server, Glama Dockerfile and verbs and the pages the agents page links to (`website/scripts/listings.spec.ts` checks the files directories list Harness from, `agents-site.spec.ts` the agents page; `LISTING_FILES` in `scripts/ci-plan.py`) | also `website-checks` | 1–4 min |
| `store/tools/` | `store-checks` (the runtime helpers' tests, the check that every package's `runtimes.sh` copy matches, the tools' offline Node tests, the local AI packages' tests; the browser and network suites stay in their own workflows). Only the files it runs and those they read beside them are its own (`ALSO` in `scripts/ci-plan.py`); the rest of `store/tools/` is outside every component | about 1 min |
| `devices/`, `.github/assets/apps/` (the Pro's and the Max's host tests check their baked app icons against this art, so it also runs `max-host-checks` and the Max's other jobs below) | `firmware-checks` | 1–2 min |
| `devices/harness-pro/` | also `pro-firmware-build` (ESP-IDF v5.5.4 build of `harness_pro.bin`, which must fit `ota_0`) and `pro-golden` (`test/golden.sh --check` with Liberation Sans, on macOS arm64 where the baseline is recorded: float maths in the code-drawn shapes differs on Linux x86-64) | build ~4 min, golden ~1 min |
| `devices/harness-max/` | also `max-host-checks` (`test/run.sh` with Clang: the turn, board, gesture, heartbeat, feed and view tests, and the Max's fonts and icons checks), `max-firmware-build` (ESP-IDF v5.5.4 build of `harness_max.bin`, which must fit `ota_0`) and `max-golden` (`test/golden.sh --check` on macOS arm64: the four M1 screens); a PR that changes a Pro file they compile, include, bake fonts or icons with, the Pro's patched USB-Serial-JTAG driver the build takes, or the icon art in `.github/assets/apps/` (`PR_READS` in `scripts/ci-plan.py`) runs them too, and any `devices/harness-pro/` change on `main` reruns them | host checks ~1 min, build ~4 min, golden ~1 min |
| `devices/harness-eye/` | also `eye-host-checks` (`test/run.sh` with Clang and the SDK's cJSON: the core, wire, screen and board-boot tests, the dial's cable frame vectors, and the Eye's art, fonts and vendored Seeed hashes checks), `eye-firmware-build` (ESP-IDF v5.5.4 ESP32-S3 build of `harness_eye.bin`, which must fit `factory`) and `eye-golden` (`test/golden.sh --check` with Liberation Sans on macOS arm64); a PR that changes a Pro or dial file they compile, include or bake fonts with (`PR_READS` in `scripts/ci-plan.py`) runs them too, and any `devices/harness-pro/` or `devices/harness-device/firmware/` change on `main` reruns them | host checks ~1 min, build ~4 min, golden ~1 min |
| anything else (docs, `scripts/tests/`, `.github/` outside `workflows/` and `actions/`) | `process-checks` only, but for the files an end-to-end suite or `cross-read-scan` runs on (below) and those a suite reads (`PR_READS` in `scripts/ci-plan.py`) | about 1.5 min |
| anything under `scripts/`, `.github/workflows/` or `.github/actions/`, the root's `Makefile`, `makefile` or `GNUmakefile`, or its `.gitattributes`, `.gitignore` or `.gitmodules`, or a `.gitattributes` at any depth (they change what every job's checkout holds or counts as untracked; a nested `.gitignore` or `.gitmodules` is its folder's), or the root's Node pin `.node-version` (the Node every Node job sets up), in any letter case | every suite (linux-e2e: its canary; windows-e2e: at least x64, and arm64 too when the PR changes Windows-only code, `.github/workflows/windows.yml` and `.node-version` among it), but for the planner's own scripts (`scripts/ci-plan.py`, `scripts/local-checks.py` and the list `scripts/windows-spec-imports.txt` it loads) and `scripts/tests/`, exactly so named, which keep their own selection: how `main`'s planner judges every PR is handled apart, and a change to the planner already needs two reviews. The planner's scripts also run `windows-e2e` on x64 (`windows.yml` loads them for its spec list), and `scripts/ci-plan.py` also runs `cli` (`cli/src/testing/windowsRunnerSpecs.ts` reads its `WINDOWS_SPECS`). `scripts/tests/` runs in `process-checks`, and a file of it another job runs selects that job's suite (`ALSO`: `test_desktop_tests.py`, `desktop_vm_fixture.py` and `run_tests.py`, the test runner, run `desktop`). 14 of the last 100 merges to `main` up to fa58fc81d7 make such a change (5 before) | every suite's |

The plan fails on a changed path that is not printable ASCII, that has a part with `~` then a digit (the shape of a
Windows short name), or that matches another tracked path or folder when letter case is ignored (`refused()` in
`scripts/ci-plan.py`).

The end-to-end suites below are selected only by their own path lists in `scripts/ci-plan.py` (`WINDOWS_SPECS`,
`DIAL_HOST_PATHS`, `DEVICE_APP_PATHS` and the functions beside them), `windows-e2e` also by the planner's scripts it loads
(above), and by a change that runs every suite (above), across
components, never by what their files read: each costs many times a unit suite, so a typical CLI pull request runs none. A file their tests only read runs its
component's unit suite. When selected, each suite's jobs gate `ci/required` like any other. The commit counts are of the
211 commits merged to `main` from 2026-11-14 to 11-21.

| Changed paths | PR check | Typical time |
| --- | --- | --- |
| Windows-only code: `pty/`, `term/`, `tui/vendor/`, `serial/`, any `install.ps1`, `cli/src/lib/ptyHost*`, `cli/scripts/windows-ci/`, the Store's pipe script `store/tools/windows-ci/`, a file under `cli/src/` or `cli/e2e/` whose own name contains `windows` or `Windows`, `.github/workflows/windows.yml`, `cli/vitest.e2e.windows.config.ts`, `cli/scripts/windows-install-manifest.mjs`, the Node pin `.node-version` (windows.yml sets up Node and fetches the Windows Node by it). x64 alone also for `cli/src/lib/windows/`, `cli/src/devices/`, `cli/src/cable/`, `cli/hook/`, `tui/`, `plugins/harness-device*/`, `website/src/app/flash-circle.ps1/`, the Store's pipe test `store/tools/windows-pipe.test.mjs` (`storePackagesPipe.windows.spec.ts` runs it) with what it and the pipe script import under `store/`: the pipe client `store/tools/local-daemon.mjs` and `local-credential.mjs`, `test-folders.mjs`, and the four agents' transports it drives with each one's `lib/localDaemon.mjs` (`WINDOWS_STORE_PIPE_PATHS`), and `windows.yml`'s specs (`WINDOWS_SPECS`) with every file one of them imports directly, its types aside, or loads by `new URL` (`scripts/windows-spec-imports.txt`, which a test of the planner keeps equal to that walk), and the module a spec tests through one it imports (`WINDOWS_SPEC_MODULE_NAMES`), the dial desk bundle `cli/scripts/windows-dial-e2e/`, what it and `cli/vitest.e2e.windows.config.ts`'s files, setup files and global setup import from `cli/e2e/harness/` and `cli/src/testing/`, the setup file `cli/vitest.setup.ts`, and what those read or start by a path built from parts, declared by hand: `cli/build-bundle.mjs`, `devices/harness-device/firmware/version.txt`, `cli/e2e/harness/reaperProcess.mjs` (`WINDOWS_E2E_HARNESS_PATHS`), what each file of that config's `include` drives through the daemon it starts from the run's bundle, which no import shows, and what it imports from `cli/src/` directly: for the accounts files `cli/src/accounts/`, the accounts service `cli/src/services/accounts.ts`, an added account's sign-in `cli/src/services/engineProbe.ts`, the core's restart into an account's home `cli/src/core/agents/restartHome.ts`, the agent's account commands `cli/src/agentClient/accounts.ts`, `switch.ts`, `accountEvents.ts` and `agentAccounts.ts`, and `cli/src/lib/quotaReports.ts`; for a message to a Terminal `cli/src/core/input.ts` and `cli/src/core/terminals/control.ts` (`WINDOWS_E2E_DRIVES`, where a test of the planner requires an entry for each file of the `include`), and the inbox follower's entry `cli/src/inboxEntry.ts` and command `cli/src/deviceClaude/inboxCommand.ts`, whose `inbox.mjs` the install check runs through `harness.exe` (`WINDOWS_FOLLOWER_PATHS`), and what says what an engine's command does, `cli/src/lib/engineLines.ts`, which `engineCommand.ts` imports (`WINDOWS_ENGINE_PATHS`), and the planner's own scripts, which `windows.yml` loads for its spec list (`PR_READS`). Other product code the harness and the testing helpers import selects it only where the rules above do. Markdown files and images there do not select it, but `tui/THIRD_PARTY_NOTICES.md`, which the TUI compiles in | `windows-e2e`: calls `windows.yml` (the PTY host's Rust tests and builds, the Windows CLI specs, the dial end to end on a stand-in dial, the accounts end to end, the install check) on `windows-latest`, and on `windows-11-arm` only for Windows-only code (`x64_only` otherwise) | x64 about 16 min, arm64 about 27 more; x64 in 100 commits, arm64 in 23 |
| A `cli/e2e/**/*.e2e.ts` file the PR adds or modifies, but `dialWindows.e2e.ts` (`windows-e2e` runs it), `diskfull.e2e.ts` (macOS only), `dialAppEvalIterm.e2e.ts` (macOS only), `agentBrowserPodman.e2e.ts` (by hand), `codexHookTrust.e2e.ts` (its own workflow) and the dial hosts' files. What every e2e file runs on: `.github/actions/cli-e2e-setup/`, `cli/e2e/harness/`, `cli/vitest.e2e*.config.ts`, `cli/ci-e2e-durations.json`. What the Orca files cover: Orca's terminal-host stand-in `cli/e2e/harness/orcaHost.ts`, `inOrca.ts`, `fakeOrca.ts`, Orca's adapter `cli/src/cable/hosts/orca.ts`, and the harness's `pluginLoop.ts` and `pluginDial.ts` that run Orca's plugin and its dial stream. What `cli/e2e/hookWait.e2e.ts` covers: `cli/src/lib/registry.ts`, `cli/src/engines/transcriptBindings.ts`, `cli/src/core/engines/sessionHookWait.ts`, `cli/src/hookServer.ts` and the hook `cli/hook/notify.mjs`. What the dial app eval's files cover: all of `cli/src/cable/hosts/`, `cli/src/testing/dialAppEval/`, the carousel model `cli/src/testing/dialCarousel.ts`, the tier B driver `cli/e2e/harness/appEval*.ts`, for the editors the devices process `cli/src/services/devices.ts`, the listener whose `vscode` stream the editors' windows open `cli/src/services/devicesListener.ts` and its path `cli/src/devices/listenerPath.ts`, the hook `cli/hook/notify.mjs`, the extension `plugins/harness-device-vscode/src/`, `cli/src/devices/vscodeExtension.ts`, `cli/src/cable/vscodeExtensionSetup.ts`, Cursor's engine `cli/src/engines/cursor/` and `cli/src/core/engines/cursorDiscovery.ts`, the harness's `cli/e2e/harness/vscodeWindow.ts`, `editorWindow.ts`, `outsideAgent.ts`, `codexOutside.ts` and `cursorOutside.ts`, for Orca the plugin's code `plugins/harness-device-orca/src/`, the devices' Orca reads `cli/src/devices/orcaHomes.ts` and `cli/src/testing/recordedOrca.ts`, the harness's `pluginDial.ts` and `pluginLoop.ts` that run it, `fakeOrca.ts`, `inOrca.ts` and `orcaHost.ts`, for every app the rest of the harness the driver runs (`desk.ts`, `fakeDial.ts`, `fakeBackend.ts`, `modInbox.ts`, `schemeApps.ts`, `codexAppCli.ts`, and for iTerm2 `herdrServer.ts`, `dialHosts.ts`, `ownTmux.ts` and `runLog.ts`), and the six files. What the dial's cards' files cover: the notices `cli/src/cable/notices.ts`, the devices process `cli/src/services/devices.ts`, the line and its limits `cli/src/lib/dialNotice.ts`, the `notify` command `cli/src/devices/notice.ts`, the cards kept through a restart `cli/src/cable/noticeFile.ts`, the Notifications setting `cli/src/cable/notifyMode.ts`, the listener that carries `notify` `cli/src/services/devicesListener.ts`, `harness device` that runs the command `cli/src/deviceClaude/command.ts`, the listener's client side `cli/src/devices/listenerClient.ts` and its path `cli/src/devices/listenerPath.ts` it asks through, the dial's usage counts `cli/src/cable/dialUsage.ts` and `cli/src/cable/dialUsageFile.ts`, the Needs you rows `cli/src/cable/needs.ts`, Voice's words `cli/src/cable/noticeReply.ts`, their send `cli/src/cable/replySends.ts` and Clarify's switch `cli/src/cable/noticeRules.ts`. What the Stop look's file covers besides the devices process: the listener that carries its report `cli/src/services/devicesListener.ts`, the plugin's Stop hook `cli/src/deviceClaude/stop.ts`, `harness device` that runs it `cli/src/deviceClaude/command.ts`, the listener's client side `cli/src/devices/listenerClient.ts` and its path `cli/src/devices/listenerPath.ts` its report goes through, and the report's wait and a yes's hold `cli/src/cable/hosts/observed.ts`. What `cli/e2e/hardwareWatch.e2e.ts` covers: the Notifications setting `cli/src/cable/notifyMode.ts`, `harness hardware watch` that sends it `cli/src/devices/client.ts`, the listener's client side `cli/src/devices/listenerClient.ts` and its path `cli/src/devices/listenerPath.ts` it goes through, the listener that carries it `cli/src/services/devicesListener.ts` and the devices process that keeps it `cli/src/services/devices.ts` | `linux-e2e`: those files on `ubuntu-24.04`, set up as the nightly shards (`.github/actions/cli-e2e-setup`, the in-memory backend), one runner per 10 hinted minutes (`cli/ci-e2e-durations.json`), at most 4; above 40 such files (after the exclusions), the full suite on the nightly's 16 shards. A change to what every file runs on runs the canary `cli/e2e/twoAccounts.spike.e2e.ts` (two daemons on the real backend, one case) beside the PR's own files, and a change that runs every suite (under `scripts/`, `.github/workflows/` or `.github/actions/`, or to a root make or Git file, the Node pin `.node-version` or a `.gitattributes` at any depth) runs it with its canary. A change to what the Orca files cover, its deletion too, runs the six that drive an Orca terminal through the stand-in on Linux (`dialOrcaFocus`, `dialOrcaFullRing`, `dialStream`, `dialPaneFollow`, `dialClaudeAppFollow`, `deviceNotify`, `LINUX_E2E_ORCA_FILES` in `scripts/ci-plan.py`) beside the PR's own files; a head without one of them fails the plan. A change to what `hookWait.e2e.ts` covers, its deletion too, runs it (`LINUX_E2E_HOOK_WAIT_FILES` in `scripts/ci-plan.py`) beside the PR's own files; a head without it fails the plan. A change to what the dial app eval's files cover, its deletion too, runs its six (`dialAppEvalClaude`, `dialAppEvalChatgpt`, `dialAppEvalVscode`, `dialAppEvalCursor`, `dialAppEvalOrca`, `dialAppEvalHeldOut`, `LINUX_E2E_APP_EVAL_FILES` in `scripts/ci-plan.py`) beside the PR's own files; a head without one of them fails the plan. A change to the dial's notices `cli/src/cable/notices.ts`, the devices process `cli/src/services/devices.ts`, the line `cli/src/lib/dialNotice.ts`, the `notify` command `cli/src/devices/notice.ts`, the kept cards `cli/src/cable/noticeFile.ts`, the Notifications setting `cli/src/cable/notifyMode.ts`, the listener that carries `notify` `cli/src/services/devicesListener.ts`, `harness device` that runs the command `cli/src/deviceClaude/command.ts` or the listener's client side `cli/src/devices/listenerClient.ts` and its path `cli/src/devices/listenerPath.ts`, its deletion too, runs `deviceNotify`, `dialNeeds` and `dialUsage` (`LINUX_E2E_DIAL_CARD_FILES`); to the Needs you rows `cli/src/cable/needs.ts`, Voice's words `cli/src/cable/noticeReply.ts`, their send `cli/src/cable/replySends.ts` or Clarify's switch `cli/src/cable/noticeRules.ts`, `dialNeeds` (`LINUX_E2E_DIAL_NEEDS_FILES`); to the dial's usage counts `cli/src/cable/dialUsage.ts` or `cli/src/cable/dialUsageFile.ts`, `dialUsage` (`LINUX_E2E_DIAL_USAGE_FILES`); to the devices process `cli/src/services/devices.ts`, which decides the second look when a turn stops, the listener that carries its report `cli/src/services/devicesListener.ts`, the plugin's Stop hook `cli/src/deviceClaude/stop.ts`, `harness device` that runs it `cli/src/deviceClaude/command.ts`, the listener's client side `cli/src/devices/listenerClient.ts` and its path `cli/src/devices/listenerPath.ts` or the report's wait and a yes's hold `cli/src/cable/hosts/observed.ts`, `deviceStopLook` (`LINUX_E2E_DIAL_STOP_LOOK_FILES`); to the Notifications setting `cli/src/cable/notifyMode.ts`, `harness hardware watch` that sends it `cli/src/devices/client.ts`, the listener's client side `cli/src/devices/listenerClient.ts` and its path `cli/src/devices/listenerPath.ts`, the listener that carries it `cli/src/services/devicesListener.ts` or the devices process that keeps it `cli/src/services/devices.ts`, `hardwareWatch` (`LINUX_E2E_HARDWARE_WATCH_FILES`), each beside the PR's own files, each once; a head without one of them fails the plan. `linux-e2e-summary` requires each selected file to run and pass: a file that collects no test fails, and a file whose every case skips on Linux passes and is listed in the job summary. macOS-only files are not verified by PR CI. A file name that is not plain fails the plan: folders of letters, digits, `_` and `-`, a file name of those and `.` that does not start with `.`; `linux-e2e` itself fails before Vitest on any other word in the plan's list, or a full flag neither `true` nor `false` | one file as long as its hint in `cli/ci-e2e-durations.json` (1 min without one), the dial app eval's 3½–7 min each; in 105 commits (none above 40 files) |
| `cli/e2e/dialHost*.e2e.ts`, `cli/e2e/deviceHerdr.e2e.ts`, `cli/vitest.e2e.dialHosts.config.ts`, all of `cli/src/cable/hosts/` (the daemon runs every adapter from its bundle, and they share the folder's code), `cableFrame.ts`, `portAccess.ts` and `roundGlyphs.ts` in `cli/src/cable/`, the carousel model `cli/src/testing/dialCarousel.ts`, the harness files the dial hosts' files drive (`dialHosts.ts`, `desk.ts`, `fakeBackend.ts`, `fakeDial.ts`, `fakeOrca.ts`, `herdrServer.ts`, `inOrca.ts`, `kittyWindow.ts`, `orcaHost.ts`, `outsideAgent.ts`, `runLog.ts`, `swayDesk.ts`, `weztermMux.ts`, `x11Desk.ts`, `zellijSession.ts` in `cli/e2e/harness/`), `.github/workflows/cli-e2e-dial-hosts.yml`, `.github/actions/cli-e2e-setup/` | `dial-hosts`: calls `cli-e2e-dial-hosts.yml`, the nightly's `e2e (dial hosts)` job (herdr, WezTerm, Zellij, kitty, an X11 desktop and sway; a missing host or a skipped case fails) | about 4 min |
| Any `device-app/` change but Markdown and the release scripts' Python tests (`device-app/scripts/test_*.py`) | `device-app-e2e`: `device-app-linux` (`linux.sh`, with the app's real install lines, on `ubuntu-22.04` and `ubuntu-22.04-arm`) and `device-app-windows` (`windows.ps1` on `windows-latest` and `windows-11-arm`) | Linux about 10 min and Windows about 15 min each arch, after the builds; in 24 commits |
| `device-app/src-tauri/src/update.rs`, `device-app/scripts/e2e/update-pair.sh`, `linux.sh` and `windows.ps1` there, `release-build.sh`, `release-check.sh`, `release-setup.sh`, `tauri*.conf.json`, `Cargo.toml`, `Cargo.lock`, the installer's hooks (`device-app/src-tauri/windows/`) | `device-app-update`: `update-pair.sh` builds 0.0.1 and 0.0.2, then `linux.sh --update` or `windows.ps1 -Update`, on `ubuntu-22.04`, `ubuntu-22.04-arm` and `windows-latest` | 13–29 min each |
| `desktop/lib/devices/`, `desktop/lib/update/tauri_signature.dart` and the `update_signature.dart` it extends, `desktop/integration_test/device_app_install_windows_linux_native_test.dart` and the `desktop/test/support/tauri_test_signer.dart` it imports, the Flutter its jobs set up (`.github/actions/desktop-flutter/`, `desktop-flutter-arm64/`), the app's `install.rs`, `packaging.rs`, `instance.rs`, `tauri*.conf.json`, the installer's hooks | `device-app-desktop`: that Desktop test installs the app on `windows-latest`, `windows-11-arm`, `ubuntu-22.04` and `ubuntu-22.04-arm`; the Linux legs install a package the test signs with a key made for the run | 9–19 min each, after the builds |
| `website/scripts/device-install.sh`, `device-app/scripts/e2e/linux-install.sh`, `https-fake-cdn.py` there, the app's `appimage_env.rs`, `packaging.rs`, `tauri*.conf.json` | `device-app-install`: `linux-install.sh`, the one-line install with no `libfuse2` against a stand-in CDN, on `ubuntu-22.04`, `ubuntu-24.04` and `ubuntu-26.04` (x64), one at a time | about 1 min each, after the x64 AppImage build |

The Device jobs' setup action, `.github/actions/device-app-setup/`, selects all four Device suites.

`device-app-build` builds each debug package the running Device suites need once (an AppImage and an NSIS installer,
x64 and arm64; `device-app-install` needs only the x64 AppImage) and hands it to their jobs as an artifact, kept 3 days;
about 7–8 min each. It is in no suite, so a suite reused after **Update branch** builds nothing, but `ci/required` needs
it: a failed build fails the gate. The Device jobs hold at most 9 runners at once. The Tauri CLI comes from a cache keyed
on `device-app/scripts/release-setup.sh`, so a pull request's first run can compile it twice per OS and architecture:
`device-app-build` and `device-app-update` start together and both miss the cache, and `ci.yml` never runs on `main`,
so no `main` run fills it.

`cross-read-scan` is no end-to-end suite: it runs on every PR that changes a component (a file one of the first table's
suites runs as its own: `cli/`, `desktop/`, `backend/`, `devices/` and the other folders there) or a file an end-to-end
suite runs as its own (`.github/workflows/windows.yml`, `.github/actions/cli-e2e-setup/action.yml`, `serial/` and the
rest of their path lists), and on a change to `scripts/ci-plan.py`, `scripts/tests/test_ci_plan.py`,
`scripts/record-ci-validation.py` (the desktop's inputs the planner's tables take), `scripts/local-checks.py` (the scan's
`CliNodeRangeTests` hold its Node guard to `ci.yml`'s `CLI_NODE_VERSION`), `scripts/windows-spec-imports.txt` (the
scan's walk of the Windows specs holds it) or the CLI lists those tables copy
(`cli/e2e/harness/dialHosts.ts`, `cli/vitest.e2e.ci.config.ts`); a change that runs every suite (above) runs this one
among them. Other files alone do not select it: docs outside the components, files under `.github/` outside `workflows/` and `actions/`, files under
`scripts/tests/` that only `process-checks` runs. It runs the
`test_ci_plan.py` tests that need every file (`FullCheckoutTests.NAMES`), the repository-wide cross-read scan among them, on a full checkout with
`CROSS_READ_SCAN_REQUIRED=1`: a skipped test fails, and so does a run of other than those tests. `process-checks`' sparse
checkout skips them. The scan takes about 20 s locally and about 0.5 runner-minutes on CI. A string the scan reads as an undeclared path blocks the PR until it is declared in
`DEPENDS` (and, for a unit suite, `PR_READS`), or added to `NOT_READS` with its reason when it is no read.

`plan` (actionlint and suite selection), `process-checks` and `ci/required` always
run (after **Update branch**, untouched components reuse their earlier result: see
[Reuse after Update branch](#reuse-after-update-branch)); `ci/required` is the only required check. On a draft PR only those three run
and `ci/required` stays blocked; marking the PR ready runs the component checks.
Normal merges directly squash the reviewed head after successful PR CI. If GitHub
requires a merge queue, its runs rerun only the three always-on jobs (about 2 minutes):
the PR run already tested the change. Queue setup is not required to merge or release.

### Actions of others

Every action that is not ours is named by its full commit, with its release beside it, and one commit has one release
name everywhere (`scripts/tests/test_action_pins.py`; Harness OS's workflows stay as they are). To raise one: read the
release's notes, take the commit its tag names (`gh api repos/<owner>/<name>/commits/<tag> --jq .sha`), and change it
in every file at once. Read what the action itself uses too: the rule sees our files only. `dtolnay/rust-toolchain`
takes a commit of its `master`, since those of its other branches are deleted in time, and each use names its
toolchain. After a change to a release workflow, one candidate from `main`.

### Reuse after Update branch

When main moves after a PR's `ci/required` passed, **Update branch** merges main into
the PR and CI runs again. The new run reuses the earlier result of each selected
component whose inputs main's new commits left untouched, and runs the rest. `plan`,
`process-checks` and `ci/required` always run, so an update that touches nothing a
component reads passes in about two minutes instead of 7–15.

A component's result is reused only when all of these hold; otherwise it runs as before:

- The new head is a merge with exactly two parents: the earlier head, then a commit on
  the PR's base branch. Any other commit, including one you push by hand, runs everything.
- The earlier head's latest `ci/required` check passed. The planner follows that check
  to its exact run and attempt, and reads that run's receipt. A component the run
  itself reused points at the run where it last ran. Each such run tested a PR's merge of its head into a commit on
  the PR's base branch: every workflow it references names one `refs/pull/<N>/merge` and one merge commit, whose
  parents are that commit and the head. GitHub takes a PR run's workflows from that merge, so a run made while the PR
  targeted another branch ran that branch's `ci.yml` and counts for nothing.
- Nothing that differs between the tested commit and the new head is a component input:
  its own directory (by the map above) or a file it may read elsewhere (`DEPENDS` in
  `scripts/ci-plan.py`: broader than the `PR_READS` that select it, as the scan misses a path joined from parts). `cli/e2e/` (apart from
  `cli/e2e/harness/`) is skipped by the CLI's own suite only, whose jobs never read it; `linux-e2e` and `dial-hosts`
  read it. Each UI
  style allowlist (`scripts/ui-style-allowlist/mobile.json`, `desktop.json`) is an input
  of the component whose job checks it, and a PR that changes one runs that component.
- No changed path is a shared input: a change that runs every suite (above), the rest of
  `.github/` and `scripts/` (the planner, its tests, GitHub's other settings), in any letter case, any lockfile or
  toolchain pin, or any path outside a component other than `docs/` (but `docs/images/`
  counts) and top-level `.md` files. The `store/tools/` files `store-checks` neither runs nor reads beside them are
  outside every component: the scan below cannot see a read of a file beside its reader. A shared change reruns every
  component.
- The PR itself changes no shared input of the first two kinds above, in any letter case: PR CI runs the PR's own
  planner and workflows.
- Every GitHub read succeeded within a minute. The plan job has read-only `actions`
  and `checks` access for these reads.

The `ci/required` receipt lists each reused component with its run id, attempt, link,
tested commit and tree, and the reason. The run summary also says why each other
component ran again. `make merge-pr` loads the planner from main's tree (main's current
commit, which contains the reviewed base), and uses it to re-derive every reuse from Git and from the runs it names. In a
temporary worktree of the PR head, made and read with no hook, no fsmonitor, symlinks checked out as plain files and no
filter or driver the PR's `.gitattributes` names (this needs git 2.41 or newer), and removed on every exit, SIGTERM and
SIGHUP (a closed terminal) included (SIGKILL cannot be caught), it also scans the reused component's sources for
reads `DEPENDS` is missing: relative paths (`../backend/...`) and quoted paths from the repository root
(`ROOT / 'cli/src/cable/serial.ts'`), outside comments. A path that could name a file inside
the component and also a real path elsewhere counts as a read of both, so a look-alike file
cannot hide a read; every path main changed, deleted ones included, counts as existing, so a
read of a deleted file is still a read. Strings that only look like paths (test data, scripts
run by hand) are listed with a reason in `NOT_READS`; a path built from parts must be
declared by hand. It refuses to merge on any mismatch, when main's copy cannot verify reuse, or when GitHub's record
of the run a reuse rests on falls short of main's plan ([the run check](#merge-an-already-reviewed-pr)).
To run everything again, push a commit to the PR.

`make merge-pr` itself runs from a clean checkout of `origin/main`'s current commit, never
the PR head: no file of the PR runs. That checkout is the merge clone: a separate clone used only for merges, never a
worktree of a clone where PR code runs, since a worktree shares that clone's `.git` config and hooks, which the
helper's git commands trust. make runs the scripts beside its own `Makefile`, and the helper refuses a working
folder outside the checkout that holds it. Before the CI wait it also refuses a path main's
planner would refuse (not plain ASCII, case twins) and a change under `.github/workflows/` or `.github/actions/`, in
any letter case (merged by hand, [below](#merge-an-already-reviewed-pr)). Its `clear` answer gives the merge
command. A change to one of these files, in any letter case (on a case-insensitive checkout an added
`scripts/Merge-validated-pr.py` overwrites main's file once merged), needs two independent
security reviews before it merges, since once merged it becomes the code `make merge-pr`
runs: the root `Makefile` (`Makefile: ;` stops make from remaking it from any other file;
`make merge-pr` refuses a PR that adds a `GNUmakefile`, `makefile` or `MAKEFILE`, which
make or a case-insensitive checkout would read instead, or a folder named as any of them or `Makefile`), and the six scripts
`make merge-pr` loads, `scripts/merge-validated-pr.py`, `queue-validated-pr.py`,
`record-ci-validation.py`, `ci-plan.py`, `local-checks.py` and `verify-cli-test-shards.py`, with the list `ci-plan.py`
loads, `scripts/windows-spec-imports.txt`.

The `plan` and `ci/required` jobs run `scripts/ci-plan.py` from the PR head. A branch
created before #991 still carries the old planner, which expects removed jobs and
fails `ci/required` for CLI, Desktop, workflow and script changes. Update the branch
from `main` before relying on its CI.

### Reuse in a batch PR

A batch PR (a branch from main with each member PR merged in) reuses
a member PR's passed result the same way. A phone PR batched with unrelated work does not
run mobile-checks again. The planner reads the members from the batch's own commits, never
from the PR's text:

- The new head's first-parent line, down to a commit on the base branch, is all
  two-parent merges. Each second parent is a member PR's tested head; one that is on the
  base branch is main merged again and brings only main's commits. A commit pushed by hand
  on that line runs everything. A batch that merged main again after its earlier head ran
  CI reads its members the same way.
- Each member's latest `ci/required` check is followed to its exact run, attempt and
  receipt, as above, and a component that member's run reused points at its original run.
- A component is reused from the first member whose run covered it and whose tested
  commit differs from the batch head in none of that component's inputs, with the same
  shared-input rules. Two members that both change a component's inputs therefore run it:
  each one's diff holds the other's change. A main change to an input after a member ran
  runs it too.
- A member whose run cannot be read is only no candidate. Its changes are still in every
  other member's diff, so a component it touched runs. With no readable member, every
  component runs.

The receipt names the batch's members in order, and `make merge-pr`, using main's copy of
the planner, refuses a receipt whose members differ from the head's merges.

### What PR CI does not run

| Check | Where it runs now | When you must run it yourself |
| --- | --- | --- |
| CLI per-file coverage gates (`test:core`, `test:harnessd`, `test:resume`, `test:orchestrator`, `test:sharing`, `test:remote-viewers`, `test:portability`, `test:local-models`) | nowhere automatically | when you change files those gates cover (`src/core/`, `src/services/`, `src/harnessd/` and each gate's area; for `test:core`, every file in `src/architecture.coreFiles.txt`, that list, and the specs in `src/architecture.coreSpecs.txt`). `test:core` runs on macOS; PR CI and each platform's `.real` specs guard Windows and Linux |
| CLI serial, PTY and login-shell specs; macOS process images | CLI release builds and verifies process images only | when you change `src/cable/` serial code, shell startup or process images; run the specs on macOS |
| The full CLI end-to-end suite (`cli/e2e`; PR CI runs a PR's own e2e files, `linux-e2e`, and the dial hosts, `dial-hosts`) | nightly and **Actions → CLI end to end → Run workflow** | for user-facing CLI flows beyond the e2e files the PR changes; start one run on the branch |
| Codex hook trust: real Codex from npm (0.172.0 and the latest) against the Harness Codex plugin as Harness installs it, in a container with no network (`cli/e2e/codexHookTrust.e2e.ts`) | weekly on the newest CLI release (Mondays 03:41 UTC), and **Actions → Codex hook trust → Run workflow** | when you change the plugin's Codex hooks (`plugins/harness-device/hooks/codex*`) or how Harness installs or trusts them (`cli/src/devices/codexPlugin.ts`, `codexPluginTrust.ts`, `cli/src/cable/dialCodexPluginSetup.ts`), and after a Codex release: one run on the branch (`cli_ref` empty tests the branch; a tag tests that release). On a Mac with Podman: `BUNDLE_OUT_DIR=<bundle> node build-bundle.mjs` in `cli/`, then `bash cli/e2e/codexHookTrust/run.sh podman <checkout> <bundle> <out>`. Its summary names each Codex version's result |
| A guest's harness against an owner's (`npm run test:guest-real`) | nowhere automatically: it needs a Mac with guest access on and a guest user | when you change guest sharing, a guest's launch or environment, Stop, or how pane titles name harnesses: the guest runs as another OS user with `env -i`, and each difference has broken something only a shared Mac showed |
| Desktop tests on macOS | nowhere automatically | when you change macOS-specific Desktop code; `make desktop-test` on a Mac |
| The Desktop's native window checks: its AppKit title bar, window zoom, History menu and keymap, built from the app's real sources (`desktop/tool/check_native_window.sh`) | nowhere automatically | when you change `desktop/macos/` or the checks in `desktop/tool/`: the `desktop-macos-native` local check, beside `desktop-macos` |
| The Harness Device VS Code extension in a real VS Code (`npm run test:vscode` in `cli/`) | nowhere automatically | when you change `plugins/harness-device-vscode/`, the `.vsix`'s packing or the record's reader (`cli/src/devices/vscodeExtension.ts`, `cli/scripts/lib/vscodeExtensionBundle.mjs`). It downloads a VS Code into a temporary folder and runs it with its own user data, extensions and home; a window opens for up to about three minutes, as the gate waits for the extension's minute counts. On a Mac the copy gets a bundle id of its own (`ai.autonomous.harness.vscode-gate`) before it runs. After the run the gate removes that id's preferences and leaves nothing under it in LaunchServices, and the run fails if `~/Library/Preferences/com.microsoft.VSCode.plist` changed |
| Harness Device on macOS (PR CI compiles only its Linux and Windows code) | nowhere automatically | when you change `device-app/`; `cargo test --locked` in `device-app/src-tauri` on a Mac |
| Harness Device end to end on macOS (`device-app/scripts/e2e/macos.sh`) and an AppImage with no `libfuse2` (`appimage-starts.sh`); PR CI runs `linux.sh`, `windows.ps1`, `update-pair.sh` and `linux-install.sh` | nowhere automatically | `macos.sh` (with `--update` and `update-pair.sh` for the update check) when you change how the app installs, starts, follows the app in front, shows its tray or updates itself on macOS: it prints `ok:` per check and runs a debug build against the fake CLI, never a person's account or a backend. `appimage-starts.sh <AppImage> <name>`, on a computer with no `libfuse2`, when you change how an AppImage starts: it starts any AppImage it is given, Desktop's public release too, in a scratch HOME from which it may reach the backend. |
| TUI native fixtures and connected shells | nowhere automatically | optional locally: `scripts/validate-tui-native.py` |
| Experience, authoring, Home Assistant and Desktop logging browser checks | **Run workflow** on their own workflows | when you change their area |
| OS image builds, VM and hardware acceptance | **Actions → Harness OS** and the other OS workflows, by hand only | for installer, image or session changes; start once with the needed inputs |

Record what you ran, with run links, in the PR. Release workflows are not a full
test suite: the CLI release runs typecheck and bundle checks, and the Desktop release
builds, signs and verifies downloads. Windows files are signed through Azure Artifact
Signing once `WINDOWS_SIGNING` is `required` ([Windows code signing](windows-code-signing.md)). A release failure is still a code failure: fix
it and cut the next version.

Do not add CI runs to a PR. Don't start **CI → Run workflow** for a PR that already has
an automatic run, and don't push again just to retrigger a failed check. Read the
failure, fix it and push once. The account runs at most 20 jobs at once (5 on macOS),
and every extra run delays every other PR.

### Recorded flaky tests

A record names the test, the job it runs in, the run where it failed and the date. It allows one rerun of that job.
A second failure is a real failure. A recorded flaky test is still a bug: its owner fixes it and removes the record.

| Test | Job | Failed | Run |
| --- | --- | --- | --- |
| `mobile/test/remote_media_download_test.dart`: the file failed to load once in a whole run in the Vietnam time zone (its message was not kept), at a head whose rerun was green (#6169); 12 of 12 alone; its cause is not found yet (#6180); if it fails again, keep the run's JSON report (`flutter test --file-reporter json:<file>`) and the whole console | whole phone suite, run locally on a Mac | 2026-12-24 | #6169 at `be31baa4fb` |
| `mobile/test/machines_load_failure_test.dart`: `Connection closed before test suite loaded`, once in three whole runs (#6284); green alone at the same head; its cause is not found yet | whole phone suite, run locally on a Mac | 2026-12-27 | #6284 at `03c38f330a` |
| `what never came goes again by itself > once as the link to A is back, and not while it is down: …` (`cli/src/services/devices.spec.ts`): timed out at 30 s with the Mac Studio's load near 25, on a PR that changes no devices code (#6129); 10 of 10 alone, three times | `cli-core`, run locally on a Mac | 2026-12-24 | #6129 at `8966f5f7ba` |
| `hosts_started_together_serve_once` (`pty/tests/control.rs`): one of eight hosts started together exited with status 1 (`tests/control.rs:383`), on a PR that changed nothing under `pty/`; not seen in the 25 failed CI runs before it | `pty-checks` | 2026-11-24 | [45326642430](https://github.com/autonomous-ai/openharness/actions/runs/45326642430) |
| `preserves native arguments, first messages and healthy installer effects` (`cli/src/engines/nativeLaunchCompatibility.golden.spec.ts`): timed out at 17 s with the Mac Studio's load near 20, on a PR that changes no engine launch (#5821); 2 of 2 alone | `cli-core`, run locally on a Mac | 2026-12-21 | #5821 at `8e25e4496e` |
| `reads a message with its parts as one unit: its data once, its parts in order, never split` (`cli/src/lib/sqlitePage.spec.ts`): timed out at 32 s with the Mac Studio's load near 16, on a PR that changes no store (#5821); 9 of 9 alone | `cli-core`, run locally on a Mac | 2026-12-21 | #5821 at `8e25e4496e` |
| `requires exactly one watch from the selected payload version, keeping one result an array` (`cli/src/scripts/windowsCiChecks.spec.ts`, `check-install.ps1`): `spawnSync powershell.exe ETIMEDOUT`, on a PR that changes no Windows code (#5846) | `windows-pty` (x64) | 2026-12-21 | [50745901046](https://github.com/autonomous-ai/openharness/actions/runs/50745901046) (attempt 2) |
| `waits a sealed-only request's own time` (`cli/src/device/deviceLink.spec.ts:592`): the `notice_post` timed-out line was seen before 10 s under fake timers, with the Mac Studio's load near 20, on a PR that changes nothing under `src/device` (#5838); 3 of 3 alone; its cause is #5848 | `cli-core`, run locally on a Mac | 2026-12-21 | #5838 at `57f2333e8b` |
| `live_launcher_timeout_retains_install_and_explains_why` (`pty/src/desktop/uninstall.rs`, `tests::native`): `QueryFullProcessImageNameW` was refused (`Access is denied (os error 5)`, `uninstall.rs:1243`), on a PR that changes nothing under `pty/` (#5870) | `windows-pty` (arm64) | 2026-12-21 | [50831053768](https://github.com/autonomous-ai/openharness/actions/runs/50831053768) |
| `finishes a 64-task mixed-engine graph with bounded parallelism and verified fan-in` (`cli/src/services/orchestrator/service.spec.ts`): timed out at 30 s with the Mac Studio's load near 14, on a PR that changes no orchestrator (#5864); 98 of 98 alone | `cli-core`, run locally on a Mac | 2026-12-21 | #5864 at `d3b646d4bd` |
| `keeps 200-harness repeated display lookups free of transcript reads` (`cli/src/lib/agentTokenUsage.spec.ts`): timed out at 30 s with the Mac Studio's load near 14, on a PR that changes no token usage (#5864); 98 of 98 alone | `cli-core`, run locally on a Mac | 2026-12-21 | #5864 at `d3b646d4bd` |
| `ends nothing of the row that has lost its process to another` (`cli/src/lib/paneOwnServer.spec.ts`): the row's process had ended, though this Stop should leave it running, once in a whole run, on a PR that changes no pane or Stop code (#6408); 30 of 30 alone; #6307 found that Stop did not end it, and what did is not found yet | `cli-core`, run locally on a Mac | 2026-12-29 | #6408 at `11acdd34c9` |
| `at a limit with no other account: told alone and never switched, until it is dismissed, and offered one that is added meanwhile` (`cli/e2e/accountSwitch.e2e.ts`, codex): the offered switch was refused `unsure`, as the core's answer to the agent's message came late, with the Mac Studio's load at 17-20, on a PR that changes no switch (#5976); 3 of 3 alone; its cause is #5985 | account e2e, run locally on a Mac | 2026-12-22 | #5976 at `269b2b94aa` |
| `concurrent test actually overlaps requests and retains failed samples` (`store/tools/local-ai/test/vllm.test.mjs:44`): `ENOENT … rename state.json.tmp`; the test reads its folder back with a second `Store` (line 64) while the first still saves the finished job, and both rename one `state.json.tmp`; on a PR that changes nothing under `store/` (#6198). No fix: the Store folder is no longer maintained; the record goes when the folder does | `store-checks` | 2026-12-25 | [51721249456](https://github.com/autonomous-ai/openharness/actions/runs/51721249456) |
| `test_a_wrong_password_is_said_so_and_many_make_the_phone_wait` (`os/tests/test_unlock.py:141`): `AssertionError: 29 != 30`; it reads the seconds left in two requests and wants them equal, and a second went by in between; on a PR that changes nothing under `os/` (#6266). No fix: `os/` is no longer maintained; the record goes when the folder does | `os-checks` | 2026-12-26 | [51881203807](https://github.com/autonomous-ai/openharness/actions/runs/51881203807) |
| `desktop-tests` shard 4 stopped at its 600 s limit with 9 files not reached and no test failed (1,816 passed): loading one file took up to 40 s on that runner, the shard's other runs that day took 4.5 to 7 minutes in all, and the pull request changes three files of the web link (#6229). No fix: a slow runner; if it comes again, the shards are balanced anew | `desktop-tests` (4) | 2026-12-25 | [51757402597](https://github.com/autonomous-ai/openharness/actions/runs/51757402597) |
| `that has stalled is ended, to be started again where it stopped` (`cli/src/lib/localModels.spec.ts`): red in two runs of the whole `src/core`, `src/lib` and `src/messages` with the Mac Studio's load at 25-35, on a change that touches no models code (#6258); green alone at the same head; the test's stall limit is 40 ms of real time; its cause is not found yet | the CLI's specs outside `test:core`, run locally on a Mac | 2026-12-26 | #6258 at `cbe83c1277` |
| `names the title it was given in its hooks, as the Claude app's sessions do` and `names none when given none` (`cli/src/testing/fakeEngineUntil.spec.ts`): `ENOTEMPTY` as the first one's folder was removed after it (line 25), then `no SessionStart hook yet` after 20 s in the second (line 62), once with the files run in three parts side by side (#6273); 3 of 3 alone. `afterEach` kills the engine and removes the folder without waiting for the hooks it started, which still write there; the failed removal leaves `root` set, so the next test starts in the half-removed folder. Not mended yet | the CLI's specs outside `test:core`, run locally on a Mac | 2026-12-26 | #6273 at `e00e351e5a` |
| `signed out, the person starts, waits for, reads and closes a harness from a terminal` (`cli/e2e/agentClient.e2e.ts:309`): `harness wait` ended by its time limit, `still working`, once in a whole run with four workers (#6273): the turn's Stop hook came 3 ms before the daemon attached the transcript, and no end was told; 3 of 3 alone; not mended yet | the CLI's end-to-end suite, run locally on a Mac | 2026-12-26 | #6273 at `7ae1856d12` |
| `claude: a switch that is cut short > the edge host killed > as it waits for the agent's turn to end: …` (`cli/e2e/accountSwitchEdges.e2e.ts:74`): the agent had gone on, but the words of the turn it was let finish were not in its conversation, twice in whole runs on a busy Mac (#6272, and batch L with four workers at a load of about 25); green alone, there and on `main`. The line reads the conversation once, right after the agent went on, without waiting for the words; why they come late is not found yet | the CLI's end-to-end suite, run locally on a Mac | 2026-12-26 | #6272 at `701be67af0`; batch L, 26 December |
| `cursor: a transcript that was replaced, then is back, …: its turn closed by its Stop, then a Cancel: true` (`cli/e2e/transcriptOpen.e2e.ts:137`): the daemon answered the Stop hook 403 in place of 200, once in the same run (#6272); green alone, there and on `main`; its cause is not found yet | the CLI's end-to-end suite, run locally on a Mac | 2026-12-26 | #6272 at `701be67af0` |
| `the master killed mid-update, as a power cut would: …` (`cli/e2e/updateHostile.e2e.ts:454`): timed out waiting 15 s, once in seven runs, in a whole end-to-end run for #6327, which changes no update code; 5 of 5 on `main`; its cause is not found yet | the CLI's end-to-end suite, run locally on a Mac | 2026-12-27 | #6327 |
| `keeps a later Cursor turn open when Cancel superseded its linked Stop registration` (`cli/e2e/hookclient.e2e.ts:165`): timed out at 20 s once in five runs on `main`, with the Mac Studio's load near 34; its cause is not found yet | the CLI's end-to-end suite, run locally on a Mac | 2026-12-27 | seen on `main` while #6327 was tested |
| `desktop/test/new_harness_guest_test.dart`: `Connection closed before test suite loaded`, once in a whole run with four workers on a busy Mac Studio (#6321); 7 of 7 alone; its cause is not found yet | whole Desktop suite, run locally on a Mac | 2026-12-28 | #6321 at `c99eb52df7` |
| `device_app_install_windows_linux_native_test.dart`: its step "End to end" stood for 31 minutes where it takes 2 to 4, until the run was cancelled, and GitHub kept no log of it, on a PR that changes no app code (#6377); green in 2 min 27 s on the rerun; its cause is not found yet; if it stands again, don't cancel it, so that its log stays | `device-app-desktop` (windows-latest) | 2026-12-28 | [52262311853](https://github.com/autonomous-ai/openharness/actions/runs/52262311853) (attempt 1) |
| `nine terminals on another computer keep their link through three TURN credential ends, …` (`cli/e2e/turnRenew.e2e.ts:134`): one of the nine misses one frame (106 of 0 to 232) at the second move to a new credential; by the log it most likely went out on the old link just before that closed, and the whole screen sent next, within 0.1 s, is the frame after it; on a branch that changes nothing of the link (batch M); 3 of 3 alone on a Mac; to be mended in #6191 | `cli-e2e` (Linux, shard 13) | 2026-12-28 | [52373998977](https://github.com/autonomous-ai/openharness/actions/runs/52373998977) (attempt 1) |
| `as its disk does not answer when it was just made: it is being added` (`cli/src/accounts/store.spec.ts:404`): timed out in a whole run with four workers; 3 of 3 alone | `cli-core`, run locally on a Mac | 2026-12-27 | local run, no link |
| `registers this computer once, uses PKCE and saves a renewable token` (`cli/src/lib/connectors/connectors.spec.ts:75`): two registrations for one, once in a whole run with four workers; 69 of 69 of its file alone; its cause is not found yet | `cli-core`, run locally on a Mac | 2026-12-27 | local run, no link |
| `a dev daemon beside the release one: each daemon's agents' hooks reach that daemon, whichever installed the hooks last (bare)` (`cli/e2e/twodaemons.e2e.ts:149`): `LAUNCH_AUTHORITY_CHANGED` once under load; 3 of 3 alone on the branch (#6191) and on `main`; its cause is not found yet | `cli-e2e`, run locally on a Mac | 2026-12-29 | #6191 at `8d0da7b318` |
| `answers no dial at once with no dial anywhere, and rings A's dial on an old backend by A's sync alone` (`cli/e2e/notifyAcrossMachines.e2e.ts:390`): answered after 1,030 ms where the test allows 1,000; 503 to 908 ms in the 14 green runs before it | `cli-e2e` (Linux, shard 2) | 2026-12-29 | [52447175879](https://github.com/autonomous-ai/openharness/actions/runs/52447175879) (attempt 1) |
| `codex: a restart while a message is being written: the message is answered at most once, and the next one is` (`cli/e2e/races.e2e.ts:178`): the message and the next one reached the agent as one prompt, no words lost; `main` does it too when the moment is forced, 0 of 89 unforced on each side; its cause is known, to be mended in #6417 | `cli-e2e` (Linux, shard 8) | 2026-12-29 | [52447175879](https://github.com/autonomous-ai/openharness/actions/runs/52447175879) (attempt 1) |
| `reads and opens an agent whose own process runs on the next server, its first server out of reach` (`cli/src/lib/terminalServerReplaced.spec.ts:527`): for a second the pane's read gave the first server's words in place of the next one's, once, on a PR that changes neither the case nor what it reads with (#6443); green in the run before it, and in 22 runs in Linux containers with 2 CPUs; its cause is not found yet, and is looked for now | `cli-tests` (5) | 2026-12-29 | [52532062438](https://github.com/autonomous-ai/openharness/actions/runs/52532062438) (attempt 1) |

### Suite details

Manual **CI → Run workflow** accepts `scope`: `cli`, `tui`, `backend`, `desktop`,
`full` (the default, all five core components), `all` (every component's suite and `cross-read-scan`), `process` (the
always-on jobs only), `cross-read-scan`, one extra component, or one end-to-end suite: `windows-e2e` (x64 and arm64),
`linux-e2e`, `dial-hosts`, `device-app-e2e`, `device-app-update`, `device-app-desktop` or `device-app-install`. `scope=linux-e2e` needs `e2e_files`, the `cli/e2e` files to run separated
by spaces; the plan fails on a file `linux-e2e` does not run. It runs the same jobs as PR CI.

`desktop-tests` uses the release's pinned Flutter SDK and shared dependency caches.
Each shard has four test workers and the bounded runner's ten-minute budget. Logs
and receipts are retained for seven days.

`backend-integration` runs the backend's integration suite (`backend/integration/`,
`vitest.integration.config.ts`) on four Linux runners. It replaces the full local run every
backend pull request needed before Ready: CI's run is that evidence, so nobody waits on a
per-Mac lock for it. Each integration file starts its own MongoDB replica set through
`mongodb-memory-server-core` (the job caches the downloaded `mongod`), so the shards share no
database; the suite opens no Redis. `vitest.integration.ci.config.ts` spreads files over the
shards by `integration/ci-durations.json`, longest first onto the least-loaded shard, as the
CLI does below; new files get the default cost and the discovered file list stays
authoritative. Each shard uploads its per-file JSON results (`backend-integration-N`) for
refreshing the hints. Reproduce one shard locally with `npx vitest run --config
vitest.integration.ci.config.ts --shard=N/4` in `backend/`.

CLI's default Vitest suite runs as five file shards on separate runners, retaining
its worker cap and isolation. Shard reports and inventories are retained as
artifacts for seven days.

CI's `vitest.ci.config.ts` uses the slow-file timing hints in `cli/ci-test-durations.json`
to distribute estimated work across the same five runners. The complete discovered
file list remains authoritative: new files receive a default cost, and obsolete
timing entries cannot select removed files. Hints are recorded from a passing CI
run and can be refreshed from its per-file JSON durations if later runs become
uneven; stale estimates affect scheduling, never coverage. Vitest keeps its normal
ordering within each shard; the normal local configuration, including file
shuffling, is unchanged. Use `--config vitest.ci.config.ts --shard=N/5` to reproduce
the CI assignment locally. The split gives every discovered file to exactly one shard
(`cli/src/ciTestSequencer.spec.ts`). No CI job compares the shards' reports; each
`cli-shard-N` artifact holds the complete file list beside what that shard ran.

The CLI's end-to-end suite (`cli/e2e`) runs in its own workflow, **CLI end to end**
(`.github/workflows/cli-e2e.yml`): nightly and on demand from a branch
(Actions → CLI end to end → Run workflow).
Sixteen Linux runners each take a shard, planned from `cli/ci-e2e-durations.json` the same
way (`--config vitest.e2e.ci.config.ts --shard=N/16` reproduces one locally). Each shard
installs tmux, zsh, tcsh and dash, starts every daemon from one bundle (`E2E_BUNDLE=1`) and
runs its files one at a time. One macOS runner, `e2e (macOS)`, runs the full-disk tests, which need
macOS disk images, with `DISKFULL=1`, then the files only macOS runs (`cli/vitest.e2e.macos.config.ts`;
a file whose whole run takes over 3 minutes for one darwin test, and whose other tests have no darwin
branch, runs that test alone with `-t`), and fails when one of those files passes no test.
`cli/src/testing/e2eOsCoverage.spec.ts` holds every e2e file kept off Linux to the macOS or Windows
config, or names in its `REASONS` why it is in neither; it reads the job too, which must run the macOS
config and each file `REASONS` filters with `-t`.
`e2e-summary` applies the default suite's rule: every
discovered file exactly once, every shard passing. Its summary records each file's duration;
`scripts/cli-e2e-durations.py` refreshes the hints from passing runs' summaries, and the summary
warns when more than half of the files have none. A failing test's complete daemon logs and engine hook logs are
uploaded as `cli-e2e-daemon-logs-N`, by file and test (`E2E_ARTIFACTS_DIR`, which works
locally too). The nightly run is advisory: a failed check makes GitHub report a PR unstable, which `make merge-pr`
refuses to merge. A pull request runs the full suite only when it adds or modifies more than 40 of the files
`linux-e2e` runs; then the 16 shards are `linux-e2e`'s and gate `ci/required`. Once it has stayed
green, run it on pull requests, make `e2e-summary` required and add it to the evidence
collector. PR CI runs a PR's own e2e files instead (`linux-e2e`, set up through the shards' action,
`.github/actions/cli-e2e-setup`) and the dial hosts (`dial-hosts`, the same workflow as the nightly's,
`cli-e2e-dial-hosts.yml`); both gate `ci/required` when selected.

Run workflow with **`agent_browser_podman`** ticked runs only `cli/e2e/agentBrowserPodman.e2e.ts`, the agent
browser on real rootless Podman: it builds the browser image, so nothing else runs beside it. Use it once for a
change to the agent browser's container, image or stream; the nightly run leaves that file out.

Run workflow with **`dial_hosts`** ticked runs only the `e2e (dial hosts)` job: `cli/e2e/dialHost*.e2e.ts` and
`cli/e2e/deviceHerdr.e2e.ts` on Ubuntu 24.04 with herdr, WezTerm and Zellij installed from their pinned, checksum-checked
releases, kitty from Ubuntu, an X11 desktop (Xvfb, openbox) and sway. There a host that is missing fails its file instead of skipping it,
and a case that skips fails the job. The shards leave these files out; the nightly run, and every manual run without
`agent_browser_podman`, includes the job. A pull request that changes a dial host's adapter runs it as `dial-hosts`.

For changes to daemon lifetime or process boundaries, select an opt-in soak and chaos workload
(`cli/e2e/endurance.e2e.ts`). On a Mac, run `SOAK=1 E2E_BUNDLE=1 SOAK_OUT=<folder> npx vitest run
--config vitest.e2e.config.ts e2e/endurance.e2e.ts` in `cli/`. The defaults are 60 minutes of soak and
30 minutes of chaos with six agents; `SOAK_MINUTES`, `CHAOS_MINUTES` and `SOAK_AGENTS` select a
smaller validation workload. Runs of at least 15 chaos minutes require every fault kind and service.
Windows, terminal streams, all service processes and a fake dial are exercised. Every turn must be
seen once, in order; the core must never restart; failed services must answer promptly and recover.
`SOAK_OUT` keeps process samples and JSON reports. Memory/descriptor growth is reported, with null
for insufficient measurement windows. Set `SOAK_MAX_MIB_PER_HOUR` or `SOAK_MAX_FDS_PER_HOUR` only
with a measured baseline for the same workload; there is no invented default growth limit. Short
smoke runs test the harness and failure paths, not long-term memory stability.

For repository process tooling only, `scope=process` runs its Python regression
tests without installing or building unrelated components. It does not validate
application changes. Workflow edits also need `actionlint` and a run exercising
the changed workflow behavior, such as the desktop cache preparation checks.

Windows test jobs cache the Rust dependencies of `pty` and `serial` for
both debug and release builds. The cache separates native targets and includes
the Rust compiler and Cargo inputs. Every build and test still runs on a hit;
a miss builds normally. PR caches can warm later revisions of that PR, not other
PRs. Release calls (`release: true`) neither restore nor save this cache.

Desktop SDK and pub caches are prepared on `main` when their inputs change by
**Prepare desktop caches**. Run that workflow on `main` after cache eviction if
needed; it does not publish anything. Release, candidate and internal builds restore
none of these caches; they download the pinned SDK and packages anew. Cache misses still
install the pinned SDK and resolve dependencies normally. macOS enables Swift Package Manager before pub get.
The shared keys include SDK version/commit, OS/architecture, and the dependency
lockfiles for pub. Desktop SDK caches omit Android/iOS engine artifacts and use
their own key, with the full SDK for the exact same version as a fallback. Cache
preparation covers macOS and both Linux architectures. Signing, notarization and
artifact checks remain required.

Desktop build jobs check out the complete `desktop/` component, their local
actions and shared packaging helpers. Keep these sparse checkout inputs current
if a build starts using another component. The pub-cache key also reads
`mobile/pubspec.lock`: a job that uses that cache checks it out too, so sparse and
full checkouts restore the same one. The Ubuntu jobs that reach the bucket (`upload-linux`,
`publish` and the others; `build-linux` has no Google Cloud access) reuse a working
Google Cloud CLI at or above the validated version, with the normal install path
as a fallback.
When installation is needed, hosted jobs use the extracted SDK directly instead
of copying it into the runner's discarded local tool cache. Authentication still
runs normally; self-hosted runners retain the upstream tool-cache behavior.

A sweep removes the caches of closed PRs (their merge refs) and of branches that
no longer exist. It runs when a branch is deleted, so our own branches' caches go
within minutes, and once a day, so a fork's closed PR, which deletes no branch
here, has its caches wait a day at most. These finished-work caches cannot warm
future releases from `main`; retaining them crowds the repository's cache
storage. The sweep uses default-branch code, reads the cache inventory once,
reads each ref's state again just before deleting, and deletes only IDs the
inventory returned for that exact ref. The default branch, tags, open PRs and
existing branches are preserved; a ref whose state cannot be read is kept and
fails the run. For a read-only preview, run
`python3 scripts/prune-finished-caches.py --repo OWNER/REPO`; `--apply` performs
the cleanup.

### Package Desktop while final checks run

When the final implementation is pushed, start `make release-desktop ARGS="--prepare"`
on that PR branch alongside its required tests and review. While Windows signing is required, the
`release` environment must allow that branch, or `sign-windows` fails and no candidate is made
([Windows code signing](windows-code-signing.md#2-github-repository-admin)). This chooses the next
version using the same tags/live-manifest rules as a release, then dispatches a
candidate build. Use an explicit version with `--prepare` when preparing a minor
bump. The candidate uses the release's normal macOS, Linux and Windows build, signing and
notarization steps and production updater settings. It writes only to a random
candidate prefix, verifies all nine downloads, and retains a small receipt in
GitHub Actions. It neither tags nor updates the product manifest or Release page.

After validation and review pass, merge and release that version normally. The
workflow automatically looks for a candidate with the same version and Desktop
build inputs, `BUILD_INPUTS` in `scripts/desktop-release-candidate.py`. It compares
Git objects for the whole `desktop/` and `scripts/` trees, the trees the Windows
builds read, `.github/actions/`, the release workflow (including its SDK/runner
pins), `device-app/scripts/release-setup.sh` (`sign-linux`'s pinned minisign),
`device-app/src-tauri/tauri.conf.json` (the key its signatures are checked
against), and root `.gitattributes`,
`.gitignore` and `.gitmodules` files. File contents, additions, removals and
executable modes are covered. Extend this input contract before a build starts
reading another component; the process suite checks that it covers every native
builder's sparse checkout.

Unrelated CLI, firmware and documentation merges, or a clean squash, can preserve
those inputs even when the full repository tree changes. Any Desktop source, asset,
dependency, native code, packaging helper, toolchain-pin or workflow change requires
another build. The receipt still identifies the producer's actual commit/full tree;
reuse records both source identities and the matching input fingerprint. GitHub's
immutable tree objects must independently confirm the producer's inputs. Truncated
or malformed responses cannot authorize reuse. The workflow checks the
producer run's successful completion, repository, workflow, source, attempt and
immutable receipt digest. Before the first copy it downloads the nine files and
compares them with the receipt: size, SHA-256 and the Linux signatures. The
installer's version is read from the installer, and publish takes only the exact
addresses this release's files were written to. Promotion
copies only the exact object generations whose sizes and SHA-256 hashes were
verified, with atomic no-overwrite conditions.
The normal version check, serialized manifest publication and nine public-download
checks still apply. Candidate packaging never substitutes for application tests
or authorizes a merge or release.

A matching in-progress candidate may finish while release preflight waits, bounded
by twenty minutes from the candidate's creation. An absent, failed, expired or changed
candidate falls back to the normal build. If a matching candidate is still live at
that deadline, preflight stops with its run link; follow that same build, then rerun
the existing release workflow (all jobs, so per-attempt paths are refreshed) after
it passes. A deadline or failed status poll does not start another
copy of a known live build.
Once any promotion copy starts, failure
stops the release rather than rebuilding over partially copied immutable objects.
Do not launch repeated candidates while implementation is still changing. A new
version published in the meantime also invalidates the planned version; prepare
the newly selected version instead.

Unused candidates expire after seven days; a daily job deletes only recognized
old candidate objects at their listed generations. A failed candidate is removed by its
own run, a consumed one by the release that published it. For process maintenance, dispatch
`test_candidate_reuse=true` for the same branch/version after its candidate passes:
it requires reuse, promotes to disposable paths, verifies all nine downloads, then
removes those objects. The candidate stays for the release, as it does after a dry run.
It cannot publish a product.

PR CI runs the TUI unit tests only. The native TUI fixtures run two at a time, with
their own homes, socket names and mock ports. To run them locally after building:

```bash
python3 scripts/validate-tui-native.py tui/target/release/harness-tui
```

This needs tmux, the pinned Node runtime, and the CLI's installed dependencies.
Do not run another copy on the same host at the same time: each fixture has a
separate port, but separate invocations use the same reserved fixture ports.

## Bound checks and preserve the result

`make validate ARGS=".harness/validation-plan.json"` runs an explicit plan, at most
two checks at once, without installing tools or retrying tests. Two `flutter test`
checks (or desktop test commands) in one folder run one after the other: concurrent
runs race on flutter_tools' shared shader outputs and can leave shaders unusable for
the tests. Create a local plan
with only the checks relevant to the diff, for example:

```json
{
  "reason": "DSH doctor/materialize shell isolation: typecheck and affected behavior",
  "minimum_free_gib": 2,
  "checks": [
    {
      "name": "cli-types",
      "cwd": "cli",
      "argv": ["node", "node_modules/typescript/bin/tsc", "--noEmit"],
      "timeout_seconds": 180
    },
    {
      "name": "cli-dsh",
      "cwd": "cli",
      "argv": ["node", "node_modules/vitest/vitest.mjs", "run", "src/dsh/command.spec.ts", "src/dsh/materialize.spec.ts", "--maxWorkers=2"],
      "timeout_seconds": 180
    }
  ]
}
```

Commands use argv arrays; use separate checks for independent work. CLI and desktop
checks can run together if memory/disk allow it. Put dependent operations in separate
plans. A scoped desktop test command should name its affected files and start with
`flutter test --no-pub --concurrency=2 --timeout=60s ...`. Two workers are a starting
point, not a fixed cap for a full suite. Choose and record a worker count that fits
the host and other running checks. The full-suite command below selects more
workers on larger hosts; use an explicit lower count when other checks are active.
Chrome and native integration tests ignore Flutter's concurrency option.
Use `make desktop-test ARGS="--shard 1/4 --workers 4"` to reproduce one CI
assignment locally. A shard alone does not validate the complete suite.
Tests legitimately needing longer can declare that explicitly. Start a necessary
broad desktop run early, with
an outer limit (initial budget: 15 minutes); investigate a timeout instead of waiting
through multiple ten-minute stalled fixtures. Budgets are diagnostic deadlines,
not permission to turn failures into success.

For Desktop VM tests, `make desktop-test` provides a bounded full-suite command.
Use `make desktop-test ARGS="test/affected_test.dart --workers 2"` for named files,
or add `--flutter /path/to/flutter` when the pinned SDK is not on `PATH`.
It runs the selected files once. Hosts with at least 16 logical CPUs use three
quarters of them, capped at 12 workers; smaller hosts use half their logical CPUs
(at least one worker). Lower `--workers` when memory or other running checks need it.
Its `--timeout 900` budget includes the initial test process and any recovery.
A slower Mac may not compile every file within it; raise it with
`ARGS="--timeout 3600"`. The `desktop-macos` receipt then records that exact
command: only `--timeout` and `--workers` may follow, since neither changes which
tests run.
Dependencies must already be installed. Browser files under `test/web/` and native
integration checks remain separate; this command does not validate those platforms.

The Desktop command records every attempt, its log hash, registered/completed case
counts, existing skips, worker count, source and toolchain/environment identities
in `.harness/validation/*-desktop-*/receipt.json`. A file counts as verified only
when all its registered cases and setup/teardown work finish successfully.
Only Flutter's exact pre-test `Invalid WebSocket upgrade request` loader error
can trigger recovery: no cases or root group may have registered in that file,
every other file must be complete, and the source/environment must still match.
Those files run once more with one worker, within the original budget. Assertions,
unknown errors, missing files/cases, timeouts and cleanup failures cannot trigger
recovery. A second startup failure still fails the command. Successful recovery
is explicitly `passed_after_startup_retry`, with the failed attempt preserved;
it must not be described as an uninterrupted passing run. Use `--no-loader-retry`
when diagnosing the startup failure itself. This bounds its cost; it does not fix
the external trigger, which remains unproven.

The runner writes logs and `receipt.json` under ignored `.harness/validation/`.
It records source commit/tree, dirty-source fingerprint, start/end times, exit codes,
timeouts, and disk preflight. A source edit during validation invalidates the receipt.
Timeout or Ctrl-C terminates only process groups started by that invocation. Tests
remain responsible for any deliberately detached daemons. macOS/Linux are supported.
Choose a lower disk minimum only for a plan whose known requirements justify it;
the default is 2 GiB, not an estimate of a full Flutter build's needs.

## Reuse evidence without hiding regressions

Record the tested SHA/tree, toolchain, dependency lock, selected checks, results,
and links in the PR. A clean squash with the same tree preserves evidence. After a
rebase, examine the diff and rerun checks covering new interactions or conflict
resolutions. Do not reuse results across dependency/toolchain changes. A dirty
receipt identifies the tested working copy, not HEAD alone.

A passing CI run satisfies the equivalent full local check; don't repeat both
before merge and then again on the merged commit. Check the merged source identity
and rerun only validation invalidated by the merge. Native checks absent from CI
still need their own evidence.

Prepare the PR description and review the diff while CI is running. For a normal
merge you need nothing more: `make merge-pr` reads the `ci/required` receipt and
checks the run itself. The collector below is for manual runs only, and its
`cli` and `desktop` scopes still expect the job set from before #991, so they fail
on current runs; `process` still works. To collect a manual run's record:

```sh
python3 scripts/record-ci-validation.py RUN_ID --scope cli --pr PR_NUMBER
```

For a run still in progress, add `--wait` and start the collector alongside review.
It observes that run every ten seconds and collects its evidence as soon as the
attempt passes. The default wait budget is 900s (`--wait-timeout`); collection gets
its own 90s budget (`--timeout`). Both durations are recorded separately. A failed
or cancelled run, changed source/attempt, or expired observation budget stops the
command. A timeout or lookup failure does not establish that CI stopped: inspect
and follow the same run ID. The collector never dispatches, cancels or retries CI,
and waiting does not bypass the required job, artifact, source or PR checks below.

Use the required CI scope (`cli`, `tui`, `backend`, `desktop`, `process`, or `full`). The command
writes a short `validation.md` and machine-readable `receipt.json` under ignored
`.harness/validation/`; use the paragraph/table in the PR's verification section.
It checks the exact run/repository/workflow, required jobs, completed steps, source
trees, and an optional PR's head/base stability. For CLI it also downloads the
coverage summary by immutable artifact ID and verifies its archive checksum and
file/case totals. Desktop scope similarly verifies the summary for both platforms
and preserves explicit startup-recovery counts. Network calls are bounded; the
default collection budget is 90s.

Exit 0 means the requested CI scope passed and covers the selected target (`HEAD`
by default): either the full source tree matches or the verified input contract
below matches. Exit 3 still saves the record but flags uncovered source changes,
a dirty working tree or a PR head mismatch for review. A clean squash with the
same tree is accepted. The receipt always retains both actual commits/trees.
`--target COMMIT` supports historical audits and labels them as covering that
commit rather than the current working copy. Missing objects need a fetch before
comparison; failed/pending runs, missing/skipped required jobs, corrupt/expired
artifacts, and changing run/PR state cannot become a successful record.

For `process` and `desktop`, CI records a `ci-source-inputs` artifact and verifies
each required job's sparse checkout before running its checks. The collector
checks that artifact's immutable digest, run/source/attempt identity and recorded
Git objects, then independently compares the selected inputs with the target.
The complete boundary is `SOURCE_INPUTS` in `scripts/record-ci-validation.py`; in
short:

| CI scope | Input boundary |
| --- | --- |
| `process` | `.github/`, `scripts/`, `cli/src/architecture.coreFiles.txt`, `cli/src/architecture.coreSpecs.txt`, `desktop/scripts/`, the CLI's and the backend's release commands, the CLI publish scripts and helpers the release uploads' tests run, `device-app/src-tauri/tauri.conf.json`, root Git configuration files and `Makefile` |
| `desktop` | `.github/`, `scripts/`, `desktop/`, `cli/`, `tests/`, `daemons/`, `store/`, `docs/images/`, `mobile/pubspec.lock`, the backend's Hub contracts and the phone's P2P/E2EE sources Desktop's tests compare with, `device-app/src-tauri/tauri.conf.json`, root Git configuration files and `Makefile` |

The root Git files are `.gitattributes`, `.gitignore` and `.gitmodules`. Directory
objects include every tracked descendant; file modes, additions and removals are
covered. Desktop's tests read CLI protocol definitions, shared layout fixtures,
daemon metadata and catalog artwork, so those are inputs too. The workflow/action
trees include toolchain pins and cache recipes. Before using a new dependency, extend
`SOURCE_INPUTS` in `scripts/record-ci-validation.py`, and for `desktop` its checkouts in the workflows too.
`process-checks` checks out what the PR head's own `SOURCE_INPUTS["process"]` declares, read as data by the
workflow's parser and never run (#5424), so a head from before a widened boundary keeps passing.
CI verifies that the checkout agrees with that contract and exposes no tracked
files outside it; the Desktop aggregate uses a smaller subset of the same inputs.

A documentation edit outside those boundaries or an unrelated firmware merge can
therefore preserve a completed run. Pass its original run ID to the collector or
merge helper; no extra option or replacement CI run is needed. The resulting
receipt says which scope was reused, records the matching fingerprint and lists
changed paths outside that scope. Review those changes and run any checks they
require separately. This is a source-input comparison, not a file-extension rule:
Desktop documentation inside `desktop/` and artwork inside `docs/images/` remain
inputs. Other CI scopes and older runs without an input receipt still require
whole-tree equality. A malformed receipt cannot authorize reuse. After a partial
rerun, the receipt must match the actual successful process job's attempt; a
stale receipt from a replaced process job is rejected.

Keep routine validation evidence in these receipts, CI artifacts and the PR body.
Do not add a documentation commit or recreate all raw logs just to record another
ordinary check. Commit a performance report when the comparison itself is useful
repository documentation. The collector records CI time separately; request,
implementation, review/merge and publication timestamps still need their own record.

For deterministic local checks, the runner can do that comparison and reuse the
original logs. Add an explicit `reuse` contract to each eligible check:

```json
{
  "name": "desktop-toolbar",
  "cwd": "desktop",
  "argv": ["flutter", "test", "--no-pub", "--concurrency=2", "--timeout=60s", "test/native_toolbar_sync_test.dart", "test/status_menu_test.dart"],
  "timeout_seconds": 180,
  "reuse": {
    "inputs": ["desktop"],
    "toolchain": [["flutter", "--version", "--machine"]]
  }
}
```

Run the plan normally first. After a documentation edit, rebase or squash, pass
its receipt to `make validate ARGS=".harness/validation-plan.json --reuse
.harness/validation/RUN/receipt.json"` (on one line). Unchanged eligible checks
are labeled `reused`, with the original timestamps, log and duration; changed or
failed checks run. A mixed failed run can contribute its independent passing
checks. There are no automatic retries and no test selection inferred from paths.

Inputs are literal checkout-relative files/directories and include tracked and
untracked source, deletions and file modes. Declare every relevant component,
fixture, configuration and dependency lock; prefer a whole component to an
incomplete hand-picked file list. Supply version commands for every tool involved.
The runner also compares the check command, executable, checkout, OS, inherited
environment and its own implementation. Tool/environment values are hashed, not
written to receipts. Missing/modified logs, changing source, failed cleanup and
an unavailable toolchain cannot satisfy reuse. Install dependencies from the
declared lock; generated or ignored build/dependency directories are not source
inputs. Reinstalling or manually modifying them requires a fresh run.

Leave out `reuse` for real engines, mutable services/hardware, native visual or
physical input checks, and performance measurements affected by host load. Their
external state needs fresh evidence. A reuse contract documents a reviewed scope;
it cannot prove that the author included every dependency. The
[October 2 pre-merge audit](performance/2026-10-02-premerge-validation.md) records
the motivating failures and the measured effect.

For a failure, isolate the failing test once. If its code, fixtures, dependencies,
or environment changed, investigate it as a possible regression. Otherwise check
existing baseline evidence before starting another baseline run. Link the exact
failure, baseline SHA, and relevant file/lockfile comparison. If no valid evidence
exists, perform one bounded baseline reproduction of the affected test. Preserve
the failure as a maintenance item; a baseline failure is not a passing full suite.
Do not repeatedly run thousands of tests to rediscover it. The October 2 desktop
[baseline record](performance/2026-10-02-buffered-diagnostic-validation.json) is
historical evidence, not an allowlist: changes to those paths need fresh checks.

If a broad run is interrupted, retain completed-file evidence only when every
registered case in that file finished and its source/environment still match.
Run every incomplete file again. A tester startup/loader error leaves that file
unverified; isolate it once and retain the original error beside the new result.
Report the combined coverage and any retries explicitly. This is not an
uninterrupted passing suite, and it is not permission to retry assertion failures
until they disappear.

## Merge an already-reviewed PR

After independent code review, required non-CI acceptance and merge authorization:

```bash
make merge-pr ARGS="PR_NUMBER --reviewed-head HEAD_SHA --reviewed-base REVIEW_BASE_SHA --merge --wait-timeout 1800"
```

Run it in the merge clone from a clean checkout of `origin/main` with the PR's head fetched
(`git fetch origin main pull/PR_NUMBER/head`, `git checkout --detach origin/main`;
fetch again before each PR, as `main` moves after each merge). It refuses, before any
CI wait, a linked worktree of another clone, a checkout that is not clean at main's current commit, a head it cannot
find (fetch it), a PR that adds a root make file or folder other than the `Makefile` file, in any letter case, and a
path main's planner refuses (not plain ASCII, a Windows short name's shape, a case twin). It also refuses, before any
CI read, a PR that changes anything under `.github/workflows/` or `.github/actions/`, in any letter case: its run
defines its own jobs, so no check of the run holds. Such a PR is merged by hand with
`gh pr merge <PR> --repo <owner/repo> --squash --match-head-commit <head>` after the two security reviews it names, and
only then ([pm.md](joining/pm.md)). The make file and path refusals come first: they hold for a PR merged by hand
too. It refuses a run that ran fewer suites than main's planner selects for the PR's
diff, from the merge base of `main` and the head (legacy `--run/--scope`: a run not started by hand
(`workflow_dispatch`), a diff that needs local checks, a scope narrower than that selection, or a
job of its scope that GitHub's record shows missing or not passed). The reviewed head must include
the reviewed `main` commit. The helper follows the latest automatic PR CI for that head whose
plan is not a draft, reads its immutable `ci/required` receipt for its source and run, checks the run (below),
rechecks the source and GitHub mergeability, then directly squash-merges with the exact
reviewed head. It verifies that the merged full tree matches the reviewed and
tested tree. It retains source, run, attempt, artifact digest and phase timings
under `.harness/validation/*-merge-*/`.
Omit `--merge` for a read-only preview.

The run check holds GitHub's record of the run to main's plan for the PR's diff; the receipt is the PR's own, so of it
only the suites the run ran and reused count. GitHub takes a PR run's workflows from
the merge it tested, so the run must be of this PR's merge into a commit on `main`: every workflow of the repository's
own it references (`ci.yml` calls at least one, and only its own) names `refs/pull/<PR>/merge` and one merge commit,
which GitHub's record gives two parents, a commit `main` holds in the merge clone (never fetched) and the head. A run
made while the PR targeted another branch is refused, and so is one whose merge commit GitHub no longer serves, and a
reused suite's earlier run made so. Every job main's plan requires (`plan`,
`process-checks` and each selected suite's) passed in GitHub's record, and a reused suite's jobs did not run again.
Within the suites: the `windows-e2e` arm64 leg and each Device build row main's plan asks for, and `linux-e2e` on
shards 1 to N, N at least main's count. Main's shard verifier reads the `linux-e2e-shard-*` artifacts: every
discovered file ran once and passed, main's canary passed when main's plan runs it, and every file main's plan selects
ran; in the full suite, so did every `cli/e2e` file at the head main's planner runs on Linux (at most 1,000). An
artifact the zip reader cannot read, or holding members neither stored nor deflated, is refused in fixed words. These
artifacts are kept 7 days; a run whose artifacts expired is refused. The local checks main requires for the diff,
mapped with the head's core lists (the ones CI's checkout read), need their receipts in the PR body as GitHub holds it
now, read with main's code as `process-checks` reads them (the one block the rendered page shows, at its top level);
the run's receipt's copy is not read. A merge group's run is held to `plan` and `process-checks`. A refusal names
what main's plan needs; the way on is **Update branch** and a merge once CI is green on the new head. The earlier run
a reused suite rests on, as main's planner accepted it, is held the same way to main's plan for that suite over its
own head's diff from `main` (their merge base): its jobs in GitHub's record of that run and attempt, and within the
suite its rows and `linux-e2e` files. Its receipt is its PR's word too. Any refusal of it names the suite, and the
way on is a commit of your own pushed to the PR (not a merge of `main`), whose CI reuses nothing: after **Update
branch**, or a pushed merge of `main`, which CI reads as one, CI would reuse that run again (its receipt is kept 14
days, its shard artifacts 7).

A merge queue is not a prerequisite for merging or releasing. Do not add `--queue`
to ordinary commands or stop an authorized merge to request queue setup. If GitHub
actually enforces a queue, the helper detects its rule and uses it, verifying the
merged tree against successful candidate CI. Explicit `--queue` is only for an
intentionally configured queue, such as a disposable integration trial.

If `main` moved since the reviewed base, the helper compares the files main's new
commits changed with the files the PR changed, both from the newest `main` the head
contains (their merge base). A file changed on both sides, a deletion on one
counting, refuses at once, before the CI wait: the helper names the files, and the
way on is **Update branch**, whose CI reruns the affected checks and reuses the rest
([Reuse after Update branch](#reuse-after-update-branch)). With none, it still waits
for and verifies CI, the suites main's planner selects among them, reads `main` and the PR's mergeability again (a
`main` that moved meanwhile has its own planner check the whole run again; on a refusal the way on is
**Update branch** and a merge once CI is green on the new head) and only then
answers `clear` for the `main` commit it names (the status line `clear: <path>`, and
`status` in the receipt); it makes no merge itself. GitHub must report the PR `clean`.
Then run the command the answer gives: it checks `main` just before it merges with
`gh pr merge <PR> --repo <owner/repo> --squash --match-head-commit <head>`, though
`main` can still move in the second between, since GitHub's merge takes no base sha. `main` has
no up-to-date rule, so the merge needs no bypass, and GitHub enforces main's rules, an
unresolved review conversation among them, at the merge. Never add `--admin`; if
`gh pr merge` refuses, run the helper again. If `main` moved or cannot be
read, the command prints "main is no longer at <sha>: run the helper again" and merges
nothing. A rewritten `main`, a `main` commit it cannot read or compare, more than one
merge base, or over 5,000 changed files on either side gets no `clear`; so does a
`main` that moved during the CI wait when CI reused results, since main's planner
checked them against the earlier `main`, and any moved `main` under legacy
`--run/--scope` evidence ("main moved; use automatic CI"). Paths equal under Unicode's
canonical caseless match (case, `ß` and `ss`, normal forms), or whose upper cases are
(a dotless `ı` and `i`), count as one file. Only
files are compared, not what imports them: a move that changed only shared inputs,
`.github/`, `scripts/`, lockfiles, the root make files or the root Git files (`.gitattributes`,
`.gitignore`, `.gitmodules`), still clears unless the PR changed the same file. A
directory that `main` renamed, where the PR added a new file, has no overlapping path:
that relies on GitHub reporting a conflict. On a conflict,
integrate `main`, review the combined change, then supply the updated reviewed
head/base. Reuse validation only for unchanged inputs; rerun only the checks the
integration affects. This is routine handling of concurrent merges: continue the
user's already-authorized merge without asking for permission again. A quiet branch
takes the direct path immediately after checks and review. Do not enable or disable
a queue based on the number of open PRs or running jobs.

A changed head/target, missing coverage,
failed/skipped required jobs or a lost response cannot report success. Inspect an
uncertain merge or enqueue without replaying the mutation. If a wait expires,
follow the same run or queued PR; do not start another validation or merge request.
Do not use `--run/--scope` for normal merges: that legacy manual-evidence mode
depends on the collector's pre-#991 job lists.

## Automatic CI and rollout

`ci.yml` runs on every PR revision and on `merge_group: checks_requested`.
`scripts/ci-plan.py` reads the complete immutable Git diff, including both sides
of renames, rather than GitHub's limited file list. PR runs check out the exact
head; queue runs check out the combined candidate. Each changed path selects only
its own component's suite, each suite that declares reading it (`PR_READS`) and each end-to-end suite whose path
list names it, across components ([PR CI](#pr-ci)); other paths outside a component select no suite. CI uses read-only repository permissions and executes no contributor code
with release credentials.

Cross-component effects are tested on PRs only where they are declared: another component's suite runs when its
`PR_READS` names the changed file, and an end-to-end suite when its path list does (`desktop/lib/devices/` runs
`device-app-desktop`, `website/scripts/device-install.sh` runs `device-app-install`). A read neither names runs nothing
more. When a change alters a protocol, wire format or shared fixture another component
reads, say so in the PR and run that component's tests locally or with
**CI → Run workflow** (`scope=desktop`, `tui`, `companions` or `mobile`).

Separate PR groups prevent cross-cancellation, but still share available runner
capacity. Related branches validate independently. Keep PRs small, inspect changes
from `main` before direct integration, and coordinate edits to shared interfaces
and frequently changed files. Main background validation may coalesce pending
snapshots; any configured queue's distinct candidates must not share that group.

The stable `ci/required` job runs even after an upstream failure. It accepts only
successful selected jobs. Deliberately inapplicable jobs may be skipped; a required
skip, cancellation, failure or missing result fails integration. Manual `full`
selects the five core suites; `all` selects every component suite, and each end-to-end suite
runs by its own scope. Manual dispatch is extra
evidence and cannot substitute for the automatic PR gate: its gate job is named `ci/by-hand`.

Do not enable or change repository protection rules as part of an ordinary merge
or release. Preserve configured PR, discussion, approval, deletion and force-push
rules. Optional queue rollout is separate repository administration, not a step
agents must complete before shipping a reviewed change.

New revisions replace active checks for the same PR, job and matrix row. Cancellation
locks belong to work jobs, leaving summaries and the always-running final gate independent: an obsolete
gate waiting for a runner cannot block the next revision. Checks no longer selected
by the new plan may finish, including when a ready PR returns to draft; they cannot
validate a newer head. Explicit runs and distinct candidates have independent
concurrency identities. The full CLI end-to-end suite runs nightly and on demand; it no longer
runs after each merge. A passing older run does not validate newer source. The nightly
run remains advisory, and missing required acceptance still prevents an authorized
release.

OS workflows run only when started by hand. Pushing to an `os/**`, `os-polish/*` or
`os-candidate/*` branch builds nothing. Start **Harness OS** (or the specific OS
workflow) on the branch once, with the inputs the change needs, and reuse its
`image_run_id` for follow-up assessments instead of building again.

**CI health** runs Mondays (05:23 UTC) and compares the last 7 days of `ci.yml` and `cli-e2e.yml` with the 7 before
(`scripts/ci-health.py`). It opens one issue labelled `proposal`, or adds one comment a week to the one open, when:

- the median or the 90th percentile of passing first-attempt runs is more than 25% over the week before (each week needs
  10 passing runs, or it says "no verdict");
- a sharded suite's slowest shard takes more than 5 minutes over its fastest (median of 5 or more sampled passing runs);
- a job used more than 80% of its `timeout-minutes`, or was cut by it;
- the 90th percentile of a job's wait for a runner is over 10 minutes;
- the last scheduled Codex hook trust job is not green, or no nightly or push e2e passed on `main` in 7 days.

A quiet week writes nothing but its run summary. Red `ci.yml` runs are counted as drafts, a missing local receipt only,
and real failures. The issue holds numbers and this repository's job and workflow names only. A run stays within 300
reads, as the account's GitHub limits are shared; one that cannot read its numbers ends red, never as a quiet week. The
PM reads its last run in the Monday scan. It measures only: it changes no CI. Investigate/revert confirmed main
regressions promptly. Preserve explicit retry
and incomplete-suite reporting; do not retry assertions until they disappear.

Release publication and Desktop prepared-package reuse retain their existing
source/evidence, signing and artifact contracts. They do not depend on a merge
queue or queue rollout. After the authorized merge, follow the component's normal
release workflow and verify its published artifacts.
