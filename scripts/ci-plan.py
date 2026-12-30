#!/usr/bin/env python3
"""Select fast CI suites from a complete Git diff and verify their final results.

A PR runs the unit suite of each component it changes and of each suite that reads a changed file (PR_READS), and each
end-to-end suite (E2E: windows-e2e, linux-e2e, dial-hosts, device-app-e2e, device-app-update, device-app-desktop,
device-app-install) whose own path list names a changed file; linux-e2e runs the CLI e2e files the PR adds or modifies.
A PR or merge group's plan fails (refused()) when a changed path is not printable ASCII, when a part of it holds ~ then
a digit, or when it or a folder on it matches another path or folder of the head when letter case is ignored.
A change under scripts/, .github/workflows/ or .github/actions/, or to the root's make files (Makefile, makefile,
GNUmakefile) or Git files (.gitattributes, .gitignore, .gitmodules), or a .gitattributes at any depth, in any letter
case, runs every suite (linux-e2e: its canary; windows-e2e: at least x64, arm64 too for Windows-only code such as
windows.yml): 14 of the last 100 merges to main up to fa58fc81d7 (5 before). The planner's own scripts
(PLANNER_FILES: ci-plan.py, local-checks.py and the list windows-spec-imports.txt) and scripts/tests/, exactly so named,
keep their own selection: the planner's scripts also run the jobs that run them (windows-e2e; the CLI suite for
ci-plan.py), and scripts/tests/ runs in process checks, a file of it another job runs selecting that job's suite
(ALSO).
A change to a component, to a file an end-to-end suite runs as its own, to this planner, its test, the tables it reads,
scripts/local-checks.py or the CLI lists they copy runs the repository-wide cross-read scan and the planner's other
full-checkout tests on a full checkout. A file under scripts/tests/ that only process checks run runs neither.
Merge groups run only the plan and process checks: the PR run already covered the code.
After GitHub merges main into a PR head whose ci/required passed, a component whose
inputs main's new commits left untouched reuses that run's result instead of running
again (docs/validation-and-release.md#reuse-after-update-branch). A shared input (shared(): what runs every suite, and
the rest of .github/ and scripts/, in any letter case), whether main or the PR changed it, leaves nothing to reuse.
Checks outside PR CI are listed in docs/validation-and-release.md#what-pr-ci-does-not-run.
"""
import argparse
import atexit
import fnmatch
import importlib.util
import json
import math
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile

# Python reads compiled files only from a new, empty folder, so what runs is the reviewed source (#5260).
sys.pycache_prefix = tempfile.mkdtemp()
sys.dont_write_bytecode = True
atexit.register(shutil.rmtree, sys.pycache_prefix, True)

_spec = importlib.util.spec_from_file_location("ci_evidence", Path(__file__).with_name("record-ci-validation.py"))
ci = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ci)

_local_spec = importlib.util.spec_from_file_location("local_checks", Path(__file__).with_name("local-checks.py"))
local_checks = importlib.util.module_from_spec(_local_spec)
_local_spec.loader.exec_module(local_checks)


CORE = {"cli", "desktop", "tui", "backend", "companions"}
EXTRA = {"website", "os", "provider", "firmware", "mobile", "daemons", "pty", "device-app", "store"}
# End to end on Windows and Linux, each selected by its own path list (below).
E2E = {"windows-e2e", "linux-e2e", "dial-hosts", "device-app-e2e", "device-app-update", "device-app-desktop",
       "device-app-install"}
SUITES = CORE | EXTRA | {"pro", "max", "eye", "cross-read-scan"} | E2E
JOBS = {
    "cli": {"cli-typecheck", "cli-tests"},
    "pro": {"pro-firmware-build", "pro-golden"},
    "max": {"max-host-checks", "max-firmware-build", "max-golden"},
    "eye": {"eye-host-checks", "eye-firmware-build", "eye-golden"},
    "desktop": {"desktop-tests"},
    # backend-integration: the Super Tab integration suite (backend/integration) in four shards (task #2459).
    "tui": {"tui-test"}, "backend": {"backend-desk", "backend-integration"}, "companions": {"companion-subsystems"},
    **{name: {name + "-checks"} for name in EXTRA},
    # windows-e2e calls windows.yml; device-app-e2e is the app on Linux and on Windows. linux-e2e's summary holds each
    # file to its own result, in both of its modes; dial-hosts calls cli-e2e-dial-hosts.yml.
    "windows-e2e": {"windows-e2e"}, "device-app-e2e": {"device-app-linux", "device-app-windows"},
    "linux-e2e": {"linux-e2e", "linux-e2e-summary"},
    **{name: {name} for name in ("dial-hosts", "device-app-update", "device-app-desktop", "device-app-install",
                                 "cross-read-scan")},
}
# all: every component's suite and the cross-read scan. The end-to-end suites cost far more runner time; each runs by
# its own scope.
MANUAL = {"full": CORE, "all": SUITES - E2E, "process": set(), **{name: {name} for name in SUITES}}
# Each component's own directory selects its suite. Everything else (docs, workflows,
# scripts, store/ but the files store-checks runs or reads (ALSO), fixtures) is covered by the plan's actionlint and
# process checks.
COMPONENTS = {"cli": "cli", "tests": "cli", "desktop": "desktop", "tui": "tui", "backend": "backend",
              "companions": "companions", "website": "website", "os": "os", "provider": "provider",
              "devices": "firmware", "mobile": "mobile", "daemons": "daemons", "pty": "pty", "term": "pty",
              "device-app": "device-app",
              # harness-install.exe's model and steps test on Linux; its Windows half runs in windows-desktop.yml.
              "installer": "pty"}
# Code inside another component that a suite runs as its own (its references are scanned as the suite's reads): the PTY
# host's suite runs the CLI's ptyhost terminal contract against the host it builds, and the host builds on the vendored
# terminal. The shipped TUI (`hn`) builds on term/ as the host does, so a term/ change runs its tests too. A file a suite
# only reads is in DEPENDS.
ALSO = {"cli/src/lib/ptyHost/": "pty", "cli/src/lib/ptyHostBackend": "pty",
        "cli/src/lib/terminalBackend.contract.ts": "pty", "tui/vendor/": "pty", "term/": "tui"}
# The Desktop VM runner and the measured file times it splits the shards by (task #3458): a change to either runs those
# shards, so a split that runs short cannot merge on process checks alone. desktop-tests runs the runner's tests too,
# and its split guard and the cross-read scan run through the scripts' test runner, so a change to it runs them too.
ALSO.update({"scripts/test-desktop.py": "desktop", "scripts/desktop-test-durations.json": "desktop",
             "scripts/tests/test_desktop_tests.py": "desktop", "scripts/tests/desktop_vm_fixture.py": "desktop",
             "scripts/tests/run_tests.py": "desktop"})
# The desktop test helper the phone's tests import (session_work_page_test.dart).
ALSO.update({"desktop/test/support/real_fonts.dart": "mobile"})
# The VS Code extension: the CLI's build inlines the folder and the CLI's vitest runs its tests.
ALSO.update({"plugins/harness-device-vscode/": "cli"})
# Orca's plugin: the CLI's build inlines the folder.
ALSO.update({"plugins/harness-device-orca/": "cli"})
# Claude Code's two plugins and the repository's marketplace: the CLI's build inlines them as Claude Code's marketplace.
ALSO.update({"plugins/harness-device/": "cli", "plugins/harness/": "cli", ".claude-plugin/marketplace.json": "cli"})
# The Store's tools: the files store-checks runs (ci.yml) and those they read beside them, by name or by a path built
# from parts (runtimes.sh), which the scan cannot see; test_ci_plan follows the names. The rest of store/tools/ (the
# browser and network suites authoring-browser-checks.yml and experience-checks.yml run, the pipe checks windows-e2e
# runs, the scripts run by hand) is in no component, as the rest of store/ is: a change to it on main reruns every suite
# after Update branch, whatever reads it beside it.
ALSO.update({f"store/tools/{name}": "store" for name in (
    "local-ai/", "local-credential.mjs", "local-credential.test.mjs", "local-daemon.mjs", "local-daemon.test.mjs",
    "port-holder.test.mjs", "runtimes.sh", "sync-runtimes.mjs", "sync-runtimes.test.mjs", "test-folders.mjs",
    "test-folders.test.mjs", "test_runtimes.py")})
# test_ci_plan's repository-wide scan and its other full-checkout tests skip in process-checks' sparse checkout, where
# two undeclared reads slipped in: their own job runs them on a full checkout. They run for a change to the planner, its
# test, the files it loads beside it (DEPENDS takes the desktop's tables from record-ci-validation.py; CliNodeRangeTests
# hold local-checks.py's Node guard to ci.yml's CLI_NODE_VERSION and cli/package.json; its walk of the Windows specs
# holds windows-spec-imports.txt) and the CLI's lists its tables
# copy (dialHosts.ts's DIAL_HOST_FILES, the CI config's exclude), and select() adds them for any change to a file a
# component or an end-to-end suite runs as its own: an undeclared read an ordinary component pull request added was
# found only by the next planner pull request or make merge-pr's reuse check, and the scan costs about 0.5
# runner-minutes (measured in #4526).
ALSO.update({path: "cross-read-scan" for path in ("scripts/ci-plan.py", "scripts/tests/test_ci_plan.py",
                                                  "scripts/record-ci-validation.py", "scripts/local-checks.py",
                                                  "scripts/windows-spec-imports.txt", "cli/e2e/harness/dialHosts.ts",
                                                  "cli/vitest.e2e.ci.config.ts")})
# The planner itself, with the list it loads (WINDOWS_SPEC_IMPORTS_FILE), keeps its own selection (ALSO: the cross-read
# scan; PR_READS: windows-e2e, and the CLI suite for ci-plan.py; plus select()) rather than every suite's: how main's
# planner judges every PR is handled apart, and a change to these files already needs two reviews.
PLANNER_FILES = frozenset({"scripts/ci-plan.py", "scripts/local-checks.py", "scripts/windows-spec-imports.txt"})
# Narrower directories that add a suite on top of their component's (the ESP32 builds and golden screens).
SUBCOMPONENTS = {"devices/harness-pro/": "pro", "devices/harness-max/": "max", "devices/harness-eye/": "eye"}

# The end-to-end suites' own paths: what each one's jobs build, run or install. Narrow on purpose, and no PR_READS but
# the planner's scripts windows.yml loads: each
# costs many times a unit suite (windows-e2e about 43 runner-minutes, the Device suites about 200 together), so only a
# change to code its jobs exercise runs one, and a typical CLI pull request runs none. A file their tests merely read
# runs its component's unit suite; reuse after Update branch still counts it (DEPENDS).
# windows-e2e: windows.yml's specs (both of its `$paths` lists, cli/-relative there), each with what it imports.
WINDOWS_SPECS = (
    "cli/src/lib/ptyHostBackend.contract.spec.ts", "cli/src/lib/ptyHostBackend.spec.ts",
    "cli/src/lib/ptyHostBackend.restart.spec.ts", "cli/src/lib/ptyHost/", "cli/src/lib/windows/",
    "cli/src/scripts/windowsCiChecks.spec.ts", "cli/src/scripts/opencodeCi.spec.ts", "cli/src/lib/uninstall/",
    "cli/src/engines/kit/hookRemoval.spec.ts", "cli/src/engines/kit/windowsHooks.spec.ts",
    "cli/src/engines/kit/windowsFiles.spec.ts", "cli/src/engines/kit/nativePaths.windows.spec.ts",
    "cli/src/engines/kit/launchExecutable.windows.spec.ts", "cli/src/dsh/runtime.windows.spec.ts",
    "cli/src/engines/removeHooks.spec.ts", "cli/src/engines/windowsHomes.spec.ts", "cli/src/cable/windowsSerial.spec.ts",
    "cli/src/cable/serialWindows.spec.ts", "cli/src/engines/kit/folderTrust.spec.ts",
    "cli/src/lib/tied.spec.ts", "cli/src/lib/connectors/call.spec.ts", "cli/src/lib/secureState.spec.ts",
    "cli/src/lib/registryLock.publish.spec.ts", "cli/src/lib/pidFileSettle.spec.ts",
    "cli/src/devices/listenerPipe.windows.real.spec.ts", "cli/src/devices/claudePlugin.windows.real.spec.ts",
    "cli/src/devices/pluginFolder.windows.real.spec.ts", "cli/src/eye/command.windows.real.spec.ts",
    "cli/src/deviceClaude/inbox.windows.real.spec.ts", "cli/src/hookCaller.windows.real.spec.ts",
    "cli/src/harnessDevicePlugin.spec.ts", "plugins/harness-device-vscode/src/",
    "cli/src/lib/engineBin.pathEntries.spec.ts", "cli/src/hookServer.wait.spec.ts",
    "cli/src/core/engines/sessionHookWait.spec.ts", "cli/src/deviceClaude/codexTurn.spec.ts",
    "cli/src/devices/codexPluginTrust.spec.ts", "cli/src/devices/codexPlugin.spec.ts",
    "cli/src/lib/engineCommand.spec.ts", "cli/src/lib/engineRuns.spec.ts", "cli/src/lib/fileLock.spec.ts",
    "cli/src/lib/purgeAgentService.spec.ts", "cli/src/lib/nativeHistoryDeletion.spec.ts",
    "cli/src/lib/nativeHistoryAuthority.spec.ts", "cli/src/engines/transcriptBindings.spec.ts",
    "cli/src/engines/kit/sessionLocation.spec.ts", "cli/src/lib/worktreeDeletion.spec.ts",
    "cli/src/core/handoffPublication.spec.ts", "cli/src/lib/agentHandoff.spec.ts", "cli/src/lib/handoffFiles.spec.ts",
    "cli/src/lib/handoffPublication.spec.ts", "cli/src/engines/kit/homeAdoption.spec.ts",
    "cli/src/engines/kit/homeCatalog.spec.ts", "cli/src/lib/engineHomes.spec.ts",
    "cli/src/lib/codexProfileDiscovery.windows.spec.ts",
    "cli/src/messages/fileReceive.windows.spec.ts", "cli/src/messages/command.windows.spec.ts",
    # The phone's engine sign-in, whose login starts from npm's .cmd shim on Windows as a launch does (#5390).
    "cli/src/lib/engineSignIn.spec.ts", "cli/src/lib/engineSignIn.windows.real.spec.ts",
    # The two real builds.
    "cli/src/lib/hostMove/hostMove.real.spec.ts", "cli/src/lib/ptyHost/drain.spec.ts",
    "cli/src/lib/windows/ptyInstall.windows.real.spec.ts", "cli/src/scripts/installPs1.spec.ts",
    "cli/src/testing/windowsPowerShell.spec.ts",
)
# windows-e2e: what windows.yml's e2e config (cli/vitest.e2e.windows.config.ts: its files, setup files and global setup)
# and the dial desk bundle (cli/scripts/windows-dial-e2e/desk.mts, which dialWindowsTools.e2e.ts builds and runs on
# Windows) import from the harness and the testing helpers, with the setup file outside them. test_ci_plan walks the
# imports. Product code they carry selects windows-e2e only where its own folder rules say so.
WINDOWS_E2E_HARNESS_PATHS = (
    "cli/vitest.setup.ts",
    *(f"cli/e2e/harness/{name}.ts" for name in ("artifacts", "artifactsSetup", "bundle", "client", "daemon", "desk",
                                                 "dialUsageDays", "fakeBackend", "fakeDial", "plainTerminal", "reaper")),
    *(f"cli/src/testing/{name}.ts" for name in ("claudeAppFixture", "codexAppFixture", "daemonEnvironment",
                                                 "daemonStubs", "dialCarousel", "executableFixture", "ghStub",
                                                 "isolatedTmux", "placeNode", "realProfile", "removeRoot", "rootProcesses",
                                                 "socketPathRoom", "spawnedRuns", "startEnvFile", "testNode",
                                                 "testPath")),
    # Run or read by a path the walk cannot see: bundle.ts and the desk's bundle.mjs build the daemon's CLI with
    # build-bundle.mjs, fakeDial.ts greets with the firmware's version, reaper.ts starts reaperProcess.mjs.
    "cli/build-bundle.mjs", "devices/harness-device/firmware/version.txt", "cli/e2e/harness/reaperProcess.mjs",
)
# windows-e2e: what each file in windows.yml's e2e config (cli/vitest.e2e.windows.config.ts, `include`) proves through
# the daemon it starts from the run's bundle, which no import walk finds, and what it imports from cli/src/ directly
# that no other rule selects. By folder where it can. test_ci_plan holds every include file to an entry.
WINDOWS_E2E_DRIVES = {
    # The dial's devices, the cable and its app hosts, and the devices' pipe: their folder rules select them already.
    "cli/e2e/dialWindows.e2e.ts": ("cli/src/devices/", "cli/src/cable/", "cli/src/lib/windows/"),
    "cli/e2e/dialWindowsTools.e2e.ts": ("cli/src/lib/windows/", "cli/scripts/windows-dial-e2e/"),
    "cli/e2e/dialWindowsAppSessions.e2e.ts": ("cli/src/cable/", "cli/src/devices/"),
    # Accounts added, signed in and removed, through the service in the core's process (#5838 broke it unplanned), and
    # engineProbe.ts, which answers engine_sign_in for an added account.
    "cli/e2e/accountsWindows.e2e.ts": ("cli/src/accounts/", "cli/src/services/accounts.ts",
                                       "cli/src/services/engineProbe.ts", "cli/src/lib/quotaReports.ts"),
    # The switch, with the core's restart of its agent into the account's home, and the agent's own `harness accounts`,
    # `switch` and `wait` with what they say of accounts.
    "cli/e2e/accountSwitchWindows.e2e.ts": ("cli/src/accounts/", "cli/src/services/accounts.ts",
                                            "cli/src/core/agents/restartHome.ts",
                                            "cli/src/agentClient/accounts.ts", "cli/src/agentClient/switch.ts",
                                            "cli/src/agentClient/accountEvents.ts",
                                            "cli/src/agentClient/agentAccounts.ts"),
    # A person's message typed into PowerShell, with one Enter; the pty host it goes through is Windows-only code already.
    "cli/e2e/terminalMessageWindows.e2e.ts": ("cli/src/core/input.ts", "cli/src/core/terminals/control.ts"),
    # A Codex agent's turns, written into a rollout its process holds open: the core's Watcher tells them (#6110).
    "cli/e2e/codexTurnsWindows.e2e.ts": ("cli/src/watcher/watcher.ts",),
}
# windows-e2e: the inbox follower's entry and command, which no spec windows.yml runs tests: check-install.ps1 runs the
# inbox.mjs they build through harness.exe, the follower's one real run (inbox.ts has its spec in WINDOWS_SPECS).
WINDOWS_FOLLOWER_PATHS = ("cli/src/inboxEntry.ts", "cli/src/deviceClaude/inboxCommand.ts")
# windows-e2e: what is said of an engine's command, which no spec in WINDOWS_SPECS imports or tests:
# engineCommand.windows.real.spec.ts (cli/src/lib/windows/) runs it through engineCommand.ts, its one proof on Windows.
WINDOWS_ENGINE_PATHS = ("cli/src/lib/engineLines.ts",)
# windows-e2e: what windows.yml's specs import (each spec WINDOWS_SPECS names and each test file its folders take,
# whatever its name: their imports but types, what they load by new URL and what they name in vi.mock() or
# vi.doMock()), that no other rule selects: a spec proves what it imports on Windows. Direct imports only: what those
# import in turn has specs of its own, and walking it would run windows-e2e for most CLI pull requests. A list beside
# this script, one path a line, which test_ci_plan holds to its walk of the specs: the plan job's checkout has no
# cli/src/ to walk.
WINDOWS_SPEC_IMPORTS_FILE = "windows-spec-imports.txt"
# About 6 KB with 185 entries.
WINDOWS_SPEC_IMPORTS_BYTES_MAX = 64 * 1024


def path_list(path, limit):
    """The entries of a path list (local_checks.path_entries), refused above limit bytes."""
    with open(path, "rb") as file:
        data = file.read(limit + 1)
    if len(data) > limit:
        raise ValueError(f"{path.name} is over {limit} bytes")
    return frozenset(local_checks.path_entries(data.decode("utf-8")))


WINDOWS_SPEC_IMPORTS = path_list(Path(__file__).with_name(WINDOWS_SPEC_IMPORTS_FILE), WINDOWS_SPEC_IMPORTS_BYTES_MAX)
# windows-e2e: a module a spec tests that it does not import itself, which the walk cannot see.
WINDOWS_SPEC_MODULE_NAMES = {
    # The real move between two terminal hosts: core/agents/hostMove.ts on lib/hostMove/moveAgent.ts, with the seed of
    # the old pane's lines. Only windows-e2e runs it.
    "cli/src/lib/hostMove/hostMove.real.spec.ts": ("cli/src/lib/hostMove/moveAgent.ts", "cli/src/lib/hostMove/seed.ts"),
}
WINDOWS_SPEC_MODULES = {module for modules in WINDOWS_SPEC_MODULE_NAMES.values() for module in modules}
# windows-e2e: the Store's pipe test, cross-platform JS that storePackagesPipe.windows.spec.ts runs and no other job
# does, and what it and the pipe script (store/tools/windows-ci/, windows_only) import under store/: the pipe client, the
# agents' transports they drive (audit W1) with the copy of the client each imports, and the test's temporary folders.
# test_ci_plan walks the imports.
WINDOWS_STORE_PIPE_PATHS = (
    *(f"store/tools/{name}.mjs" for name in ("windows-pipe.test", "local-credential", "local-daemon", "test-folders")),
    *(f"store/agents/{transport}.mjs" for transport in ("autonomous-grid/lib/harness", "harness-monitor/lib/bridge",
                                                         "machine-monitor/lib/daemon", "memories/lib/bridge")),
    *(f"store/agents/{agent}/lib/localDaemon.mjs" for agent in ("autonomous-grid", "harness-monitor", "machine-monitor",
                                                                "memories")),
)
# Harness Device's suites: what each of ci.yml's Device jobs tests. "dir/" is a folder; a "*" matches within the last
# name. Each also selects on the jobs' setup action, as dial-hosts on its own: device-app-update's jobs and the
# device-app-build packages the others install set up through it.
DEVICE_APP_SETUP = ".github/actions/device-app-setup/"
DEVICE_APP_PATHS = {
    # The app end to end on Linux and on Windows: any change to it.
    "device-app-e2e": ("device-app/", DEVICE_APP_SETUP),
    # One build updating to the next: the updater, the pair of builds, each driver's update path, how a release builds,
    # the app's configuration and dependencies, and the Windows installer's hooks, which run in the updater's install.
    "device-app-update": (DEVICE_APP_SETUP, "device-app/src-tauri/src/update.rs",
                          "device-app/scripts/e2e/update-pair.sh",
                          "device-app/scripts/e2e/linux.sh", "device-app/scripts/e2e/windows.ps1",
                          "device-app/scripts/release-build.sh", "device-app/scripts/release-check.sh",
                          "device-app/scripts/release-setup.sh", "device-app/src-tauri/tauri*.conf.json",
                          "device-app/src-tauri/Cargo.toml", "device-app/src-tauri/Cargo.lock",
                          "device-app/src-tauri/windows/"),
    # Desktop installs the app: Desktop's half, the Linux signature check it runs (with the update check that one
    # extends), the end-to-end install test and the test signer it signs the Device package with, so a change to how
    # that package's signature is made or checked runs it; the Flutter its jobs set up on each arch, and the app's
    # install, packaging and instance code and the Windows installer's hooks.
    "device-app-desktop": (DEVICE_APP_SETUP, ".github/actions/desktop-flutter/", ".github/actions/desktop-flutter-arm64/",
                           "desktop/lib/devices/", "desktop/lib/update/tauri_signature.dart",
                           "desktop/lib/update/update_signature.dart",
                           "desktop/integration_test/device_app_install_windows_linux_native_test.dart",
                           "desktop/test/support/tauri_test_signer.dart",
                           "device-app/src-tauri/src/install.rs", "device-app/src-tauri/src/packaging.rs",
                           "device-app/src-tauri/src/instance.rs", "device-app/src-tauri/tauri*.conf.json",
                           "device-app/src-tauri/windows/"),
    # The one-line install on each Ubuntu: the website's script, its stand-in CDN, and how the AppImage starts.
    "device-app-install": (DEVICE_APP_SETUP, "website/scripts/device-install.sh",
                           "device-app/scripts/e2e/linux-install.sh",
                           "device-app/scripts/e2e/https-fake-cdn.py", "device-app/src-tauri/src/appimage_env.rs",
                           "device-app/src-tauri/src/packaging.rs", "device-app/src-tauri/tauri*.conf.json"),
}
# The debug packages (bundle, arch) the Device suites' jobs install, in device-app-build's order. That job is in no
# suite's JOBS: its rows are the running suites' packages, so a suite reused after Update branch builds nothing and its
# jobs skip, while ci/required still needs the job (a failed build fails the gate).
DEVICE_APP_PACKAGES = (("appimage", "x64"), ("appimage", "arm64"), ("nsis", "x64"), ("nsis", "arm64"))
DEVICE_APP_BUILDS = {"device-app-e2e": DEVICE_APP_PACKAGES, "device-app-desktop": DEVICE_APP_PACKAGES,
                     "device-app-install": (("appimage", "x64"),)}
# linux-e2e: a CLI e2e file the PR adds or modifies, but those another job runs: windows-e2e the dial and the apps'
# sessions on it on Windows, diskfull.e2e.ts needs macOS, the dial app eval's iTerm2 file needs macOS (iTerm2 is a Mac
# app; the tester runs it, docs/plans/2026-11-22-dial-eval-iterm2-design.md), so does Rex's (the Rex Server app is a Mac
# app; docs/specs/2026-11-25-dial-rex.md), the agent browser's Podman file runs by hand (about 50 minutes), Codex hook
# trust runs real Codex in a container, weekly and by hand (codex-hook-trust.yml), and dial-hosts the files that need
# the hosts installed (cli/e2e/harness/dialHosts.ts's DIAL_HOST_FILES, which the CI config leaves out).
LINUX_E2E_NEVER = {"cli/e2e/dialWindows.e2e.ts", "cli/e2e/dialWindowsAppSessions.e2e.ts", "cli/e2e/diskfull.e2e.ts",
                   "cli/e2e/dialAppEvalIterm.e2e.ts", "cli/e2e/dialRex.e2e.ts", "cli/e2e/agentBrowserPodman.e2e.ts",
                   "cli/e2e/codexHookTrust.e2e.ts"}
# What every e2e file runs on but none tests itself: the jobs' setup action (its real backend, which dial-hosts does not
# ask for), the harness, Vitest's e2e configs and the timing hints. A change to one runs linux-e2e's canary, a short file
# (two daemons on the real backend, one case) beside the PR's own; the canary's own deletion runs it, so that PR fails.
LINUX_E2E_CANARY = "cli/e2e/twoAccounts.spike.e2e.ts"
LINUX_E2E_CANARY_PATHS = (".github/actions/cli-e2e-setup/", "cli/e2e/harness/", "cli/vitest.e2e*.config.ts",
                          "cli/ci-e2e-durations.json", LINUX_E2E_CANARY)
# The e2e files that drive an Orca terminal through Orca's terminal-host stand-in (InOrca with a handle) and run on
# Linux; the macOS-only ones are run locally (docs/plans/2026-11-21-dial-linux-followups-plan.md, Verification), as no
# PR CI suite runs macOS.
LINUX_E2E_ORCA_FILES = ("cli/e2e/dialOrcaFocus.e2e.ts", "cli/e2e/dialOrcaFullRing.e2e.ts", "cli/e2e/dialStream.e2e.ts",
                        "cli/e2e/dialPaneFollow.e2e.ts", "cli/e2e/dialClaudeAppFollow.e2e.ts",
                        "cli/e2e/deviceNotify.e2e.ts")
# What they cover and no other linux-e2e file does: the stand-in, InOrca, the fake orca CLI, Orca's adapter, and the
# harness's loop that runs Orca's plugin and its dial stream (dialStream.e2e.ts drives them). A change to one runs them
# beside the PR's own files; its deletion too, as a canary path's does.
LINUX_E2E_ORCA_PATHS = ("cli/e2e/harness/orcaHost.ts", "cli/e2e/harness/inOrca.ts", "cli/e2e/harness/fakeOrca.ts",
                        "cli/src/cable/hosts/orca.ts", "cli/e2e/harness/pluginLoop.ts", "cli/e2e/harness/pluginDial.ts")
# The hooks that wait while their session is admitted, and what they run on: the registry, the transcript bindings, the
# wait, the hook server and the hook. A change to one runs the file beside the PR's own; its deletion too, as the Orca
# paths' does.
LINUX_E2E_HOOK_WAIT_FILES = ("cli/e2e/hookWait.e2e.ts",)
LINUX_E2E_HOOK_WAIT_PATHS = ("cli/src/lib/registry.ts", "cli/src/engines/transcriptBindings.ts",
                             "cli/src/core/engines/sessionHookWait.ts", "cli/src/hookServer.ts", "cli/hook/notify.mjs")
# The dial app eval's tier B files (docs/plans/2026-11-21-dial-app-eval-design.md,
# docs/plans/2026-11-22-dial-eval-vscode-cursor-design.md for VS Code's and Cursor's and
# docs/plans/2026-11-22-dial-eval-orca-design.md for Orca's), and what they cover: the hosts' adapters, the eval's
# catalog and grader, the carousel model and the tier B driver; for the editors, the devices process and the listener
# whose `vscode` stream the windows of both tiers open (and its path), the hook, the extension and its setup, Cursor's
# engine and discovery, and the harness's editor windows and outside agents; for Orca, its plugin's code, the devices' Orca reads
# (its homes and the recorded app), the harness's loop that runs the plugin and its dial stream, Orca's fake CLI and
# terminal-host stand-in, and InOrca; for every app, the rest of the harness the driver runs (its desk, dial, backend,
# mod inbox, scheme apps and ChatGPT's Codex CLI; iTerm2's tmux and herdr with the recording wrapper and the herdr-only
# process table: test_ci_plan walks the imports), the clip its dial sends for the voice gate to hear, and whether
# Clarify is on (cli/src/cable/noticeRules.ts), which the adapters read for a card's buttons. A change to one runs them
# beside the PR's own files; its deletion too, as the Orca paths' does.
LINUX_E2E_APP_EVAL_FILES = ("cli/e2e/dialAppEvalClaude.e2e.ts", "cli/e2e/dialAppEvalChatgpt.e2e.ts",
                            "cli/e2e/dialAppEvalVscode.e2e.ts", "cli/e2e/dialAppEvalCursor.e2e.ts",
                            "cli/e2e/dialAppEvalOrca.e2e.ts", "cli/e2e/dialAppEvalHeldOut.e2e.ts")
LINUX_E2E_APP_EVAL_PATHS = ("cli/src/cable/hosts/", "cli/src/testing/dialAppEval/", "cli/src/testing/dialCarousel.ts",
                            "cli/e2e/harness/appEval*.ts", "cli/src/services/devices.ts",
                            "cli/src/services/devicesListener.ts", "cli/src/devices/listenerPath.ts", "cli/hook/notify.mjs",
                            "plugins/harness-device-vscode/src/", "cli/src/devices/vscodeExtension.ts",
                            "cli/src/cable/vscodeExtensionSetup.ts", "cli/src/engines/cursor/",
                            "cli/src/core/engines/cursorDiscovery.ts", "plugins/harness-device-orca/src/",
                            "cli/src/devices/orcaHomes.ts", "cli/src/testing/recordedOrca.ts",
                            "cli/src/cable/__fixtures__/heardClip.ts", "cli/src/cable/noticeRules.ts",
                            *(f"cli/e2e/harness/{name}.ts" for name in ("vscodeWindow", "outsideAgent", "codexOutside",
                                                                         "cursorOutside", "editorWindow", "fakeOrca",
                                                                         "inOrca", "orcaHost", "pluginDial",
                                                                         "pluginLoop", "desk", "fakeDial", "fakeBackend",
                                                                         "modInbox", "schemeApps", "codexAppCli",
                                                                         "herdrServer", "dialHosts", "ownTmux",
                                                                         "runLog")),
                            *LINUX_E2E_APP_EVAL_FILES)
# The dial's cards, their Needs you rows and their counts (#4845): the notices, kept and closed in
# cli/src/cable/notices.ts, and the devices process that rings, counts and draws them decide what deviceNotify and
# dialNeeds assert, and dialUsage's --list and --done output, the waiting cards it counts, the limit on a second notice
# and the tiers of the turn ends it counts. So do the line each of the three rings and its limits
# (cli/src/lib/dialNotice.ts), the `notify` command's `shown <id>`, `--list` and `--done` that each reads
# (cli/src/devices/notice.ts), and the cards kept through a restart (cli/src/cable/noticeFile.ts): each file restarts
# with a card pending, dialUsage to count it no second time. So do the Notifications setting read from dial-notify.json
# (cli/src/cable/notifyMode.ts): deviceNotify writes {"mode":"you"} and asserts the tile and drawer, and every other
# case of the three runs in its default 'full', in which dialUsage asserts an alert turn end; and the listener that
# carries the `notify` command, its --list and its --done (cli/src/services/devicesListener.ts), which all three run,
# with the command's way there: `harness device` that runs it (cli/src/deviceClaude/command.ts) and the listener's
# client side and path it asks through (cli/src/devices/listenerClient.ts, listenerPath.ts). A change to one runs them
# beside the PR's own files; its deletion too, as the Orca paths' does.
# A card between two computers of one account (#5597) is notifyAcrossMachines': the three frames read from another computer (cli/src/cable/noticeFrames.ts), the
# dial host's cards from it (remoteNotices.ts), the card's home posting and closing them (noticePosts.ts), the host's
# syncs (noticeSyncs.ts), the devices' requests for them (cli/src/services/devicesNotices.ts), who the account's dial
# hosts are (cli/src/lib/accountDial.ts), and the lane and fleet that carry them (cli/src/device/deviceLink.ts,
# deviceFleet.ts, cli/src/services/fleet.ts).
LINUX_E2E_DIAL_CARD_FILES = ("cli/e2e/deviceNotify.e2e.ts", "cli/e2e/dialNeeds.e2e.ts", "cli/e2e/dialUsage.e2e.ts",
                             "cli/e2e/notifyAcrossMachines.e2e.ts")
LINUX_E2E_DIAL_CARD_PATHS = ("cli/src/cable/notices.ts", "cli/src/services/devices.ts", "cli/src/lib/dialNotice.ts",
                             "cli/src/devices/notice.ts", "cli/src/cable/noticeFile.ts", "cli/src/cable/notifyMode.ts",
                             "cli/src/services/devicesListener.ts", "cli/src/deviceClaude/command.ts",
                             "cli/src/devices/listenerClient.ts", "cli/src/devices/listenerPath.ts",
                             "cli/src/cable/noticeFrames.ts", "cli/src/cable/remoteNotices.ts",
                             "cli/src/cable/noticePosts.ts", "cli/src/cable/noticeSyncs.ts",
                             "cli/src/services/devicesNotices.ts", "cli/src/lib/accountDial.ts",
                             "cli/src/device/deviceLink.ts", "cli/src/device/deviceFleet.ts",
                             "cli/src/services/fleet.ts")
# The rows of a dial that says `needs`, drawn by cli/src/cable/needs.ts, the words its Voice and Clarify send the agent
# with the card quoted (cli/src/cable/noticeReply.ts), the send that answers that card alone or refuses
# (cli/src/cable/replySends.ts) and whether Clarify is on (cli/src/cable/noticeRules.ts): dialNeeds alone plugs one in
# and answers a card.
LINUX_E2E_DIAL_NEEDS_FILES = ("cli/e2e/dialNeeds.e2e.ts",)
LINUX_E2E_DIAL_NEEDS_PATHS = ("cli/src/cable/needs.ts", "cli/src/cable/noticeReply.ts", "cli/src/cable/replySends.ts",
                              "cli/src/cable/noticeRules.ts")
# The dial's usage counts: the devices count the day into dial-usage.json through cli/src/cable/dialUsage.ts and
# cli/src/cable/dialUsageFile.ts, and dialUsage alone asserts those counts.
LINUX_E2E_DIAL_USAGE_FILES = ("cli/e2e/dialUsage.e2e.ts",)
LINUX_E2E_DIAL_USAGE_PATHS = ("cli/src/cable/dialUsage.ts", "cli/src/cable/dialUsageFile.ts")
# The second look when a turn stops (docs/plans/2026-11-26-needs-you-right-design.md, Part 5): the devices process
# decides it (cli/src/services/devices.ts), and deviceStopLook asserts it; dialUsage, which counts a yes of it, runs for
# that file already as a card file. The Stop hook deviceStopLook runs is `harness device claude stop` and `codex stop`
# (cli/src/deviceClaude/stop.ts, run by cli/src/deviceClaude/command.ts), whose line for a yes (stopOutput) it expects;
# its report reaches the devices through the listener's client side and path (cli/src/devices/listenerClient.ts,
# listenerPath.ts) and its nudge (cli/src/services/devicesListener.ts); and the hosts hold an outside session's stop for
# that report and a yes's continuation until it ends (cli/src/cable/hosts/observed.ts, which runs the dial app eval's
# files too, as the hosts' folder), which deviceStopLook times by their constants and whose missed report it reads in
# the log.
LINUX_E2E_DIAL_STOP_LOOK_FILES = ("cli/e2e/deviceStopLook.e2e.ts",)
LINUX_E2E_DIAL_STOP_LOOK_PATHS = ("cli/src/services/devices.ts", "cli/src/services/devicesListener.ts",
                                  "cli/src/deviceClaude/stop.ts", "cli/src/cable/hosts/observed.ts",
                                  "cli/src/deviceClaude/command.ts", "cli/src/devices/listenerClient.ts",
                                  "cli/src/devices/listenerPath.ts")
# The Notifications setting from the menu-bar app: hardwareWatch sends `harness hardware watch`
# (cli/src/devices/client.ts, which reads the mode line and prints the setting back) a mode, which reaches the devices
# through the listener's client side and path (cli/src/devices/listenerClient.ts, listenerPath.ts) and its notify
# (cli/src/services/devicesListener.ts). It asserts the exact dial-notify.json the setting writes
# (cli/src/cable/notifyMode.ts), and that a finished turn ends silent under Needs you and alert under All again, as the
# devices process (cli/src/services/devices.ts) keeps the setting, says it to the watch and lowers a turn's end by it.
LINUX_E2E_HARDWARE_WATCH_FILES = ("cli/e2e/hardwareWatch.e2e.ts",)
LINUX_E2E_HARDWARE_WATCH_PATHS = ("cli/src/cable/notifyMode.ts", "cli/src/services/devicesListener.ts",
                                  "cli/src/services/devices.ts", "cli/src/devices/client.ts",
                                  "cli/src/devices/listenerClient.ts", "cli/src/devices/listenerPath.ts")
DIAL_HOST_FILES = ("cli/e2e/dialHost*.e2e.ts", "cli/e2e/deviceHerdr.e2e.ts")
# dial-hosts: those files, the code they run and the job's own definition. The daemon runs every host adapter from its
# bundle, and the adapters share their folder's code (observed.ts finds the hosts): the whole folder, and what it and the
# files import from the cable. The files drive them through the harness's stand-in dial and desk and each host's helper.
# test_ci_plan walks the imports.
DIAL_HOST_PATHS = (
    "cli/e2e/harness/dialHosts.ts", "cli/vitest.e2e.dialHosts.config.ts", "cli/src/cable/hosts/",
    "cli/src/testing/dialCarousel.ts",
    # The stand-in dial finds its console user as the real one does (fakeDial.ts imports usbConsoleUser.ts, #6122), and
    # with it the serial code that runs on the computer.
    *(f"cli/src/cable/{name}.ts" for name in ("cableFrame", "devWatch", "dialClock", "dialogLines", "noticeRules",
                                              "portAccess", "portStream", "quotaStop", "roundGlyphs", "serial",
                                              "usbConsoleUser", "windowsSerial")),
    "cli/src/cable/__fixtures__/heardClip.ts",
    *(f"cli/e2e/harness/{name}.ts" for name in ("desk", "fakeBackend", "fakeDial", "fakeOrca", "herdrServer", "inOrca",
                                                 "kittyWindow", "modInbox", "orcaHost", "outsideAgent", "runLog", "swayDesk",
                                                 "weztermMux", "x11Desk", "zellijSession")),
    ".github/workflows/cli-e2e-dial-hosts.yml", ".github/actions/cli-e2e-setup/",
)
# The names linux-e2e passes on: they reach the jobs' shells through env, and Vitest as file filters, so plain names only.
E2E_FILE = re.compile(r"cli/e2e/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.e2e\.ts")
# Answer 6: one runner per 10 hinted minutes (cli/ci-e2e-durations.json), at most 4. Above 40 files the full suite runs
# instead, as the nightly runs it: cli-e2e.yml's `shard: [1..16]`, `vitest.e2e.ci.config.ts --shard=N/16`, which its
# duration sequencer splits.
LINUX_E2E_RUNNERS = 4
LINUX_E2E_FILES_MAX = 40
LINUX_E2E_RUNNER_MS = 600_000
LINUX_E2E_FULL_SHARDS = 16

# website/scripts/listings.spec.ts checks the files directories list Harness from: the root's server.json (the Official
# MCP Registry; agents-site.spec.ts reads its npm name too), glama.json and the two marketplaces, and from the plugin
# both name (their `source`) its Cursor, Claude Code and Codex manifests, its two MCP server files, the logo Cursor's
# manifest names and its skill; it also holds the bundle's tools to the CLI's MCP server and Glama's image to its
# Dockerfile. agents-site.spec.ts reads the CLI's verbs and checks that the repository pages the agents page links to
# exist. A root file's name has no folder and the rest are joined from parts: the scan sees none.
LISTING_FILES = ("server.json", "glama.json", ".claude-plugin/marketplace.json", ".cursor-plugin/marketplace.json",
                 *(f"plugins/harness/{name}" for name in (".claude-plugin/plugin.json", ".codex-plugin/plugin.json",
                                                          ".cursor-plugin/plugin.json", ".mcp.json", "mcp.json",
                                                          "assets/logo.svg", "skills/harness/SKILL.md")),
                 "cli/src/agentClient/mcp.ts", "cli/docker/harness-mcp/Dockerfile", "cli/src/cli.ts", "README.md",
                 "cli/README.md", "docs/design/2026-10-11-agent-client.md")

# Tim's icon, drawn for the apps and the devices from one master by docs/branding/tim/build_icons.py, which the Pro's
# test_app_icons.py runs with --check in firmware-checks: its script, its master and every file it writes or reads
# (paths it builds from parts, which the cross-read scan cannot see). test_ci_plan's
# test_every_file_tims_icon_script_writes_or_reads_runs_the_firmware_checks fails on one missing here.
TIM_ICONS = ("desktop/assets/app_icon.png", "desktop/linux/harness.png", "desktop/macos/Runner/AppIcon.icon/",
             "desktop/macos/Runner/Assets.xcassets/AppIcon.appiconset/", "desktop/windows/runner/resources/app_icon.ico",
             "docs/branding/tim/build_icons.py", "docs/branding/tim/tim-framed.svg", "mobile/assets/app_icon.png",
             "mobile/ios/Runner/Assets.xcassets/AppIcon.appiconset/") + tuple(
    f"mobile/android/app/src/main/res/{path}" for path in (
        "drawable/ic_launcher_background.xml", "drawable/ic_launcher_foreground.xml",
        "drawable/ic_launcher_monochrome.xml", "mipmap-anydpi-v26/ic_launcher.xml", "mipmap-hdpi/ic_launcher.png",
        "mipmap-mdpi/ic_launcher.png", "mipmap-xhdpi/ic_launcher.png", "mipmap-xxhdpi/ic_launcher.png",
        "mipmap-xxxhdpi/ic_launcher.png"))

# Reuse after Update branch. Reusing an earlier result needs every file a suite may read outside its own directory,
# because main's commits were never tested together with this PR: these sets are broad on purpose, as the scan misses a
# path joined from parts, and a miss here would reuse a stale result. "dir/" is a prefix, else a file.
# test_ci_plan.CrossReadTests scans the components' sources and fails on an undeclared read.
# The desktop VM tests run in a sparse checkout of exactly these inputs (ci-source-inputs.py).
DEPENDS = {
    "backend": ("cli/src/lib/productHealthContract.ts", "cli/src/lib/productUsageContract.ts",
                "cli/src/lib/dialUsageContract.ts", "daemons/frames.json",
                "desktop/lib/measurement/", "mobile/lib/measurement/",
                "provider/reference-provider/", "tests/fixtures/"),
    # desk.ts: the CLI's panes a tab must equal the backend's (deskTab.spec.ts, #5656).
    # devices/harness-pro/firmware/: the dial app eval's tier A builds the Pro sim in cli-tests, and proSim.ts hands the
    # whole folder to pro_sim.sh (docs/plans/2026-12-07-pro-app-eval-design.md).
    # terminalRelay.ts: remoteWindows.spec.ts holds its window bound to the backend relay's real buckets.
    # voice.ts: voiceStream.spec.ts holds the daemon's longest second try of a voice to the backend fallback's (#5804).
    # voiceTerms.ts: voiceTerms.spec.ts holds the daemon's words for the ear to the backend's.
    "cli": ("backend/src/lib/deviceAck.vectors.json", "backend/src/lib/deviceAckCore.ts",
            "backend/src/lib/desk.ts", "backend/src/lib/terminalRelay.ts", "backend/src/lib/voiceTerms.ts",
            "backend/src/routes/voice.ts", "desktop/",
            "cli/e2e/harness/", "devices/harness-device/firmware/main/ui/habitat/focus_faces.c",
            "devices/harness-device/firmware/test/vectors/", "devices/harness-device/firmware/version.txt",
            "devices/harness-pro/firmware/", "docs/contracts/", "mobile/", "pty/", "store/", "tui/"),
    "companions": ("cli/", "docs/research/2026-09-30-memory-batch-extraction-cases.json",
                   "docs/research/2026-09-30-memory-extraction-cases.json"),
    # Its generators write (and its checks may compare) these outputs.
    # daemons/e2e/client.mjs and its test load their packages from cli/ (a path built from parts); daemons-checks
    # installs them with npm ci in cli/, which reads its package files and any cli/.npmrc, and client.mjs loads
    # cli/src/testing/localDaemon.ts with tsx (#4996): all of cli/, as for the companions and pty, which install there.
    "daemons": ("backend/src/lib/daemonRoster.g.ts", "cli/", "companions/src/companion/",
                "desktop/assets/daemon-art/", "desktop/lib/daemons/illustrated_alignment.g.dart",
                "desktop/lib/daemons/plates.g.dart",
                "desktop/lib/daemons/roster.g.dart", "mobile/lib/daemons/plates.g.dart", "mobile/lib/daemons/roster.g.dart"),
    # The round's test_upload_flasher.py and the Pro's test_upload_checks.sh and test_flash_checks.sh read the flasher.
    # TIM_ICONS: above.
    "firmware": ("cli/scripts/", "cli/src/", "daemons/plates/tux.mjs", "daemons/review/traits.html",
                 "daemons/tools/illustrated/daemon_art.py", "daemons/tools/plate.mjs", "desktop/assets/model-icons/claude.png",
                 "website/src/app/flash-circle.sh/flash-circle.sh") + TIM_ICONS,
    # Harness Max still builds Pro sources: a Pro change on main reruns a Max PR's Max jobs rather than reusing them.
    # A Pro-only PR runs them only when it changes a file the Max compiles (PR_READS).
    "max": ("devices/harness-pro/",),
    # Harness Eye builds the Pro's compositor and the dial's cable: a Pro or dial firmware change on main reruns an Eye
    # PR's jobs. A PR that changes only those runs them when it changes a file the Eye reads (PR_READS).
    "eye": ("devices/harness-device/firmware/", "devices/harness-pro/"),
    # Its tools also import the web release scripts; its tests see only the sparse inputs.
    "desktop": ci.SOURCE_INPUTS["desktop"] + ("website/scripts/harness-web-assets.mjs", "website/scripts/precompress.mjs"),
    # Its release tests read both release workflows (test_release_workflow.py) and the signing action's inputs
    # (test_windows_sign.py), each through a path built from parts.
    # app_list.rs holds its Linux app-list entry to the vectors every writer of it reads.
    "device-app": (".github/actions/windows-signing/action.yml", ".github/workflows/release-desktop.yml",
                   ".github/workflows/release-device.yml", "tests/fixtures/app-list-entry-vectors.json"),
    "mobile": ("backend/src/lib/desk.ts", "backend/src/routes/desk.ts", "backend/src/types/productHealthContract.ts",
               "backend/src/types/productUsage.ts", "cli/src/", "daemons/banner.json", "daemons/frames.json",
               "daemons/plates.json", "daemons/roster.json", "desktop/", "docs/performance/"),
    # pty-checks also runs the CLI's ptyhost contract, which imports CLI code.
    # os-checks reads the CLI's dial ids (cli/src/cable/serial.ts), its version and the TUI it packages;
    # term/ by hand: the update fixture copies `git ls-files -- tui term`, which the scan cannot see.
    "os": ("cli/", "devices/harness-device/firmware/README.md", "docs/naming-system.md", "docs/terminology.md", "term/", "tui/"),
    "pty": ("cli/", "desktop/windows/runner/resources/app_icon.ico"),
    # store-checks: the local AI packages' packaging test compares their toolchain/node.sh copies, port-holder.test.mjs
    # imports four agents' libs, and sync-runtimes.mjs --check compares every agent's and viewer's runtimes.sh copy
    # (a path joined from parts, which the scan cannot see). store/tools/: local-ai's vllm.test.mjs hands its validator
    # '../../file' as test data, which the scan reads as a path built into that folder; a change to a file there the
    # job does not own is a shared input still (ALSO).
    "store": ("store/agents/", "store/tools/", "store/viewers/"),
    # THIRD_PARTY_NOTICES.md: tui/src/main.rs includes ../THIRD_PARTY_NOTICES.md, which names a root file too.
    "tui": ("THIRD_PARTY_NOTICES.md", "cli/package.json", "os/network.py", "os/onboarding.py", "os/root/usr/bin/hn",
            "tests/fixtures/shared-pane-layouts.json"),
    # device-install.spec.ts holds the one-line installer's app-list entry to the vectors. LISTING_FILES: above.
    "website": ("backend/src/", "cli/packages/harness-mcp/", "cli/src/agentClient/accounts.ts", "cli/src/agentClient/commands.ts", "cli/src/agentClient/readUsage.ts", "cli/src/agentClient/switch.ts", "cli/src/lib/newCommand.ts",
                "cli/src/messages/command.ts", "desktop/lib/core/phone_app_links.dart",
                "docs/branding/app-logo/harness-app-icon-512.png",
                "tests/fixtures/app-list-entry-vectors.json", *LISTING_FILES),
}
# An end-to-end suite reads what the unit suites of the code it runs read, and all of that code: windows.yml builds the
# PTY host (with the terminal vendored in tui/vendor/) and the serial bridge, and runs the CLI's specs, the dial
# plugins' and the website's flasher; the Device jobs run the app, Desktop's install of it and the website's one-line
# installer. linux-e2e and dial-hosts run the CLI's e2e files on its build, which inlines the dial plugins and Claude
# Code's marketplace; linux-e2e also starts the real backend.
DEPENDS.update({
    "windows-e2e": DEPENDS["cli"] + DEPENDS["pty"] + (
        "cli/", "tests/", "plugins/", ".claude-plugin/marketplace.json", "pty/", "serial/", "term/", "tui/vendor/",
        "website/"),
    # device-app/src-tauri/: dialAppFilterOnDial.e2e.ts starts the Device app's debug build (with a dial, by hand).
    # devices/harness-pro/scripts/: chiefInstall.e2e.ts runs a tester's install of Chief (on macOS alone).
    # .github/actions/, in both: their setup action's folder (a shared input), where the scan also places the action's
    # `../backend`.
    "linux-e2e": DEPENDS["cli"] + ("cli/", "tests/", "plugins/harness-device-orca/", "plugins/harness-device-vscode/",
                                   "plugins/harness-device/", "plugins/harness/", ".claude-plugin/marketplace.json",
                                   "backend/", "device-app/src-tauri/", "devices/harness-pro/scripts/",
                                   ".github/actions/"),
    "dial-hosts": DEPENDS["cli"] + ("cli/", "tests/", "plugins/harness-device-orca/", "plugins/harness-device-vscode/",
                                    "plugins/harness-device/", "plugins/harness/", ".claude-plugin/marketplace.json",
                                    ".github/actions/"),
    "device-app-e2e": DEPENDS["device-app"] + ("device-app/",),
    "device-app-update": DEPENDS["device-app"] + ("device-app/",),
    "device-app-desktop": DEPENDS["device-app"] + DEPENDS["desktop"] + ("device-app/", "desktop/"),
    "device-app-install": DEPENDS["device-app"] + ("device-app/", "website/scripts/device-install.sh"),
    # The scan reads every component's files and the docs their strings may name; the planner's tables name them all.
    # So after Update branch it is reused only when main's new commits change none of them.
    "cross-read-scan":tuple(sorted({path.split("/", 1)[0] + "/" for path in (*COMPONENTS, *ALSO, *SUBCOMPONENTS)}
                                    | {"docs/"})),
})

# Selection. The files each suite reads outside its own directory, as narrow as the scan shows: a PR that changes one
# runs that suite (#4033 changed a CLI file Desktop's tests read and ran the CLI's suite only). Each is inside the
# suite's DEPENDS above. Name files, not their folders: a folder runs its reader on every PR that touches it.
# test_ci_plan.CrossReadTests scans the components' sources against these too; a path built from parts is declared by
# hand, or named in full where it is read. A miss here runs one suite too few on a PR; reuse still sees the change.
PR_READS = {
    "backend": ("cli/src/lib/productHealthContract.ts", "cli/src/lib/productUsageContract.ts",
                "cli/src/lib/dialUsageContract.ts", "daemons/frames.json",
                "desktop/lib/measurement/", "mobile/lib/measurement/",
                "provider/reference-provider/", "tests/fixtures/"),
    # desk.ts: deskTab.spec.ts holds the CLI's panes a tab to the backend's (#5656).
    # engine_identity.dart: engineLabs.spec.ts holds the CLI's engine labels and labs to the Desktop's (#5214).
    # cli/scripts/connector-assets.mjs, which a spec imports, names the connector icons' desktop and phone copies it writes.
    # store/: the dsh specs read its agents, viewers and starter (the scan skips them: paths outside every component).
    # focus_faces.c: roundGlyphs.spec.ts holds the daemon's copy of the dial's glyph table to the firmware's.
    # version.txt: the e2e fake dial greets with the round firmware's version (fakeDial.spec.ts).
    # devices/harness-pro/firmware/: proSim.ts hands the whole folder to pro_sim.sh, and a Pro or Max change that breaks
    # the Pro sim must run the dial app eval's tier A in cli-tests.
    # scripts/ci-plan.py: cli/src/testing/windowsRunnerSpecs.ts reads its WINDOWS_SPECS, which CLI specs check.
    # terminalRelay.ts: remoteWindows.spec.ts holds its window bound to the backend relay's real buckets.
    # voice.ts: voiceStream.spec.ts holds the daemon's longest second try of a voice to the backend fallback's (#5804).
    # voiceTerms.ts: voiceTerms.spec.ts holds the daemon's words for the ear to the backend's.
    "cli": ("backend/src/lib/deviceAck.vectors.json", "backend/src/lib/deviceAckCore.ts",
            "backend/src/lib/desk.ts", "backend/src/lib/terminalRelay.ts", "backend/src/lib/voiceTerms.ts",
            "backend/src/routes/voice.ts",
            "cli/e2e/harness/", "desktop/assets/connector-icons/",
            "desktop/lib/connectors/connector_icons.dart", "desktop/lib/measurement/product_health_contract.dart",
            "desktop/lib/state/agent_handoff_file.dart", "desktop/lib/widgets/engine_identity.dart",
            "desktop/test/viewer/deviceAck.vectors.json", "desktop/test/viewer/deviceHistory.vectors.json",
            "devices/harness-device/firmware/main/ui/habitat/focus_faces.c",
            "devices/harness-device/firmware/test/vectors/", "devices/harness-device/firmware/version.txt",
            "devices/harness-pro/firmware/", "docs/contracts/", "mobile/assets/connector-icons/",
            "mobile/lib/phone/connector_icons.dart", "mobile/test/viewer/deviceAck.vectors.json",
            "mobile/test/viewer/deviceHistory.vectors.json", "mobile/test/viewer/machineKeys.vectors.json",
            "pty/", "scripts/ci-plan.py", "store/", "tui/"),
    "companions": ("cli/", "docs/research/2026-09-30-memory-batch-extraction-cases.json",
                   "docs/research/2026-09-30-memory-extraction-cases.json"),
    # Its generators write (and its checks may compare) these outputs.
    # daemons/e2e/client.mjs and its test load their packages from cli/ (a path built from parts); daemons-checks
    # installs them, and client.mjs loads cli/src/testing/localDaemon.ts with tsx (#4996): the cli/src/ files here are
    # the helper and every file it loads. test_ci_plan's test_every_file_the_daemon_helper_loads_selects_daemons
    # follows its imports and fails on one missing here, or on one listed it no longer loads.
    "daemons": ("backend/src/lib/daemonRoster.g.ts", "cli/package-lock.json", "cli/package.json",
                "cli/src/config/env.ts", "cli/src/config/envFields.ts", "cli/src/config/harnessHome.ts",
                "cli/src/config/loadEnv.ts", "cli/src/config/localPath.ts", "cli/src/config/terminalConfig.ts",
                "cli/src/config/testIsolation.ts",
                "cli/src/engines/kit/pane.ts", "cli/src/engines/openclaw/contract.ts", "cli/src/lib/accountHome.ts",
                "cli/src/lib/authSession.ts", "cli/src/lib/cleanText.ts",
                "cli/src/lib/computerIdentity.ts", "cli/src/lib/daemonRecord.ts", "cli/src/lib/daemonState.ts",
                "cli/src/lib/deleteSecretFile.ts", "cli/src/lib/hookAuth.ts", "cli/src/lib/knownLine.ts",
                "cli/src/lib/localCredential.ts",
                "cli/src/lib/localSocket.ts", "cli/src/lib/localTransport.ts", "cli/src/lib/log.ts",
                "cli/src/lib/offThreadExec.ts", "cli/src/lib/ownProcess.ts", "cli/src/lib/patientExec.ts",
                "cli/src/lib/processEnd.ts",
                "cli/src/lib/processProof.ts", "cli/src/lib/ptyHost/client.ts", "cli/src/lib/ptyHost/instance.ts",
                "cli/src/lib/ptyHost/launch.ts", "cli/src/lib/ptyHost/protocol.ts", "cli/src/lib/removePath.ts",
                "cli/src/lib/secureState.ts", "cli/src/lib/terminalEnvironment.ts", "cli/src/lib/unreachable.ts",
                "cli/src/lib/windows/daemonPipe.ts", "cli/src/lib/windows/installedHost.ts",
                "cli/src/lib/windows/pipeAuth.ts", "cli/src/lib/windows/pipeClient.ts",
                "cli/src/lib/windows/processTable.ts",
                "cli/src/testing/localDaemon.ts", "cli/src/testing/socketPathRoom.ts",
                "companions/src/companion/plates/", "companions/src/companion/roster.g.ts", "desktop/assets/daemon-art/",
                "desktop/lib/daemons/illustrated_alignment.g.dart", "desktop/lib/daemons/plates.g.dart",
                "desktop/lib/daemons/roster.g.dart", "mobile/lib/daemons/plates.g.dart", "mobile/lib/daemons/roster.g.dart"),
    # test_touch_ui.py holds the dial's host names and busy fuse to the daemon's (cli/src/cable/hosts/hostDetect.ts,
    # cli/src/services/devices.ts REMIND_MS), and draws the daemon's held-Reply lines (cli/src/cable/paneDelivery.ts
    # HELD_LINES) on its Needs line. The Pro's run.sh checks main/pod/app_icons.c against every file in
    # .github/assets/apps (gen_app_icons.py --check, test_app_icons.py); .github/ already reruns every suite on reuse.
    # The round's test_upload_flasher.py and the Pro's test_upload_checks.sh and test_flash_checks.sh read the flasher
    # through ../ paths and upload-flasher.sh's FLASHER, which the cross-read scan cannot see.
    "firmware": (".github/assets/apps/", "cli/src/cable/hosts/hostDetect.ts", "cli/src/cable/paneDelivery.ts",
                 "cli/src/services/devices.ts",
                 "daemons/plates/tux.mjs", "daemons/review/traits.html", "daemons/tools/illustrated/daemon_art.py",
                 "daemons/tools/plate.mjs", "desktop/assets/model-icons/claude.png",
                 "website/src/app/flash-circle.sh/flash-circle.sh") + TIM_ICONS,
    # The Pro files the Max's builds compile, include or bake fonts with (main/CMakeLists.txt,
    # bootloader_components/wdt_pc/CMakeLists.txt, test/run.sh and test/golden.sh; the bootloader compiles the Pro's
    # wdt_pc.c, Talk the Pro's voice files, and the update the Pro's fw_update.c with its test_fw_update.c, on the host
    # over the Pro's host_esp stubs). test_ci_plan's test_every_pro_file_the_max_builds_read_selects_max
    # fails on one missing here.
    # By hand, as that scan cannot see them: the Pro's patched USB-Serial-JTAG driver, which the Max's top-level
    # CMakeLists.txt builds instead of IDF's (EXTRA_COMPONENT_DIRS), and gen_app_icons.py, which test_max_icons.py runs
    # with --max --check against main/app/max_app_icons.c and the art in .github/assets/apps, as the Pro's run.sh does.
    "max": (".github/assets/apps/",) + tuple(f"devices/harness-pro/firmware/{path}" for path in (
        "bootloader_components/wdt_pc/wdt_pc.c", "components/esp_driver_usb_serial_jtag/",
        "fonts/Inter-Bold.ttf", "fonts/Inter-Regular.ttf", "fonts/Inter-SemiBold.ttf", "fonts/JetBrainsMono-Medium.ttf",
        "fonts/LiberationSans-Regular.ttf", "main/app/pod_glue.h", "main/app/pro_app.h", "main/app/pro_voice.h",
        "main/audio/audio_capture.h", "main/audio/beep_tone.c", "main/audio/beep_tone.h", "main/audio/pro_recorder.c",
        "main/audio/pro_recorder.h", "main/audio/pro_voice.c", "main/audio/voice_buffer.c", "main/audio/voice_buffer.h",
        "main/board/board.h", "main/board/power.h", "main/cable/cable_features.c", "main/cable/cable_features.h",
        "main/cable/cable_frame.c", "main/cable/cable_frame.h", "main/cable/cable_json_guard.c",
        "main/cable/cable_json_guard.h",
        "main/cable/cable_link.c", "main/cable/cable_link.h", "main/cable/cable_machines.c",
        "main/cable/cable_machines.h",
        "main/cable/cable_types.h", "main/cable/hello_pace.c", "main/cable/hello_pace.h", "main/cable/pro_cable.c",
        "main/cable/pro_cable.h", "main/display/display_fallbacks.inc", "main/display/gt911.c", "main/display/gt911.h",
        "main/display/pro_canvas.c",
        "main/display/pro_canvas.h", "main/display/pro_display.h", "main/display/pro_font_type.h",
        "main/display/pro_frame.c", "main/display/pro_frame.h", "main/display/terminal.c",
        "main/display/terminal.h", "main/display/touch_health.c", "main/display/touch_health.h",
        "main/pod/decisions.h",
        "main/pod/engine_logos.c", "main/pod/engine_logos.h", "main/pod/needs.c", "main/pod/needs.h", "main/pod/pets.c",
        "main/pod/pets.h", "main/pod/pets_ask.c", "main/pod/pets_codex.c", "main/pod/pod_apps.c",
        "main/pod/pod_apps.h", "main/pod/pod_card.c", "main/pod/pod_card.h",
        "main/pod/pod_draw.c", "main/pod/pod_draw.h", "main/pod/pod_mem.h", "main/pod/pod_model.c",
        "main/pod/pod_model.h", "main/pod/pod_nav.h", "main/pod/pod_pet.c", "main/pod/pod_pet.h",
        "main/pod/pod_shared.c", "main/pod/pod_time.c", "main/pod/pod_time.h", "main/pod/pod_types.h",
        "main/pod/pod_view.h", "main/pod/pod_view_shared.h",
        "main/pro_app_api.h",
        "main/sys/config_store.c", "main/sys/config_store.h", "main/sys/crash_record.c", "main/sys/crash_record.h",
        "main/sys/device_mac.c", "main/sys/device_mac.h", "main/sys/fw_update.c", "main/sys/fw_update.h",
        "main/sys/last_words.c", "main/sys/last_words.h", "main/sys/ram_telemetry.c", "main/sys/ram_telemetry.h",
        "main/sys/wdt_pc.h", "main/task_stacks.h",
        "scripts/gen_app_icons.py", "scripts/gen_fonts.py", "test/host_esp/driver/gpio.h",
        "test/host_esp/esp_app_desc.h", "test/host_esp/esp_app_format.h", "test/host_esp/esp_attr.h",
        "test/host_esp/esp_err.h", "test/host_esp/esp_log.h", "test/host_esp/esp_ota_ops.h",
        "test/host_esp/esp_partition.h", "test/host_esp/esp_random.h", "test/host_esp/esp_system.h",
        "test/host_esp/esp_timer.h", "test/host_esp/freertos/FreeRTOS.h", "test/host_esp/freertos/task.h",
        "test/host_esp/hal/efuse_hal.h", "test/host_esp/mbedtls/sha256.h", "test/test_fw_update.c",
        # The toast width test (#5364): test_max_view.c includes toast_lines.h and measures every line of the list.
        "test/toast_lines.h", "test/toast_lines.txt")),
    # The Pro and dial files the Eye's builds compile, include or bake fonts with (main/CMakeLists.txt, test/run.sh,
    # test/golden.sh and test/eye_render.sh, over every source under its main/ and test/: they compile them by a glob).
    # On the host they build over the Pro's host_esp stubs, and run.sh checks the dial's cable vectors and frame test.
    # test_ci_plan's test_every_shared_file_the_eye_builds_read_selects_eye fails on one missing here.
    "eye": tuple(f"devices/harness-device/firmware/{path}" for path in (
        "main/cable_frame.c", "main/cable_frame.h", "main/cable_json_guard.c", "main/cable_json_guard.h",
        "main/hello_pace.c", "main/hello_pace.h", "scripts/gen_cable_vectors.py", "test/test_cable_frame.c",
        "test/vectors/cable_frame.txt")) + tuple(f"devices/harness-pro/firmware/{path}" for path in (
        "fonts/Inter-Bold.ttf", "fonts/Inter-Regular.ttf", "fonts/Inter-SemiBold.ttf", "fonts/JetBrainsMono-Medium.ttf",
        "fonts/LiberationSans-Regular.ttf", "main/display/display_fallbacks.inc", "main/display/pro_canvas.c",
        "main/display/pro_canvas.h", "main/display/pro_display.h", "main/display/pro_font_type.h",
        "main/display/pro_frame.c", "main/display/pro_frame.h", "main/display/terminal.c", "main/display/terminal.h",
        "main/pod/engine_logos.h", "main/pod/pod_draw.c", "main/pod/pod_draw.h", "main/pod/pod_mem.h",
        "main/pod/pod_types.h", "scripts/gen_fonts.py", "test/host_esp/driver/gpio.h", "test/host_esp/driver/i2s_std.h",
        "test/host_esp/esp_app_desc.h", "test/host_esp/esp_attr.h", "test/host_esp/esp_err.h",
        "test/host_esp/esp_heap_caps.h", "test/host_esp/esp_log.h", "test/host_esp/esp_random.h",
        "test/host_esp/esp_task_wdt.h", "test/host_esp/esp_timer.h", "test/host_esp/freertos/FreeRTOS.h",
        "test/host_esp/freertos/semphr.h",
        "test/host_esp/freertos/task.h", "test/host_esp/mbedtls/sha256.h", "test/host_esp/sdkconfig.h")),
    # Its tests run in a sparse checkout (ci.SOURCE_INPUTS["desktop"]) and read these from it. By hand: the phone's
    # lockfile, store/ (its agents, branding and hands-on list) and docs/images/ (the Store's example images
    # store_discover_test.dart opens); the scan skips a path outside every component. Its tools also import the web
    # release scripts.
    "desktop": ("backend/src/lib/communityContract.ts", "backend/src/lib/hubMetricsContract.ts", "cli/src/engines/",
                # account_lines_test.dart holds an agent at work's line to the dial's (#6005).
                "cli/src/accounts/__fixtures__/lines.json",
                # The agent browser's fix commands, shared with the CLI (#5080).
                "cli/src/agentClient/__fixtures__/browser-fix-vectors.json",
                # personal_variables_drift_test.dart holds the test home's lists to the CLI's path variables (#5923).
                "cli/src/config/localPath.ts",
                "cli/src/lib/__fixtures__/github-repository-vectors.json",
                # state_words_test.dart holds an agent's state words to the one list the phone reads too (#6169).
                "cli/src/lib/__fixtures__/state-words.json",
                # The Desktop's dialog tests read the kinds and lines the daemon sends (#5479, #5694).
                "cli/src/lib/dialogLines.ts", "cli/src/lib/e2ee/applicationFrames.ts",
                "cli/src/lib/e2ee/core.ts", "cli/src/lib/engineInstall.ts", "cli/src/lib/engineLaunch.ts",
                # sign_in_page_test.dart holds Desktop's sign-in pins to the daemon's (#5661).
                "cli/src/lib/engineSignIn.ts",
                # agent_account_state_test.dart holds its switch reasons to the daemon's one list (#5993).
                "cli/src/lib/productUsageContract.ts",
                "cli/src/lib/relayFrames.ts", "cli/src/lib/shellProtocol.ts", "cli/src/lib/viewerFrames.ts",
                # The Windows pipe's shared proof vectors.
                "cli/src/lib/windows/__fixtures__/pipe-auth-vectors.json", "cli/src/messages/wire.ts",
                # usage_read_outcome_test.dart pins the daemon's late and busy usage sentences (#5298).
                "cli/src/services/usage.ts",
                "cli/src/sharing/protocol.ts", "daemons/frames.json", "docs/images/",
                "daemons/plates.json",
                "daemons/roster.json", "daemons/tools/illustrated/appearance.py", "daemons/tools/illustrated/daemon_art.py",
                "daemons/tools/illustrated/generate.py",
                # tauri_signature_test.dart holds Desktop's pinned update key to the Device app's.
                "device-app/src-tauri/tauri.conf.json", "mobile/pubspec.lock", "store/",
                "tests/fixtures/shared-pane-layouts.json",
                # device_app_launcher_test.dart holds the app-list entry Desktop writes to the vectors.
                "tests/fixtures/app-list-entry-vectors.json",
                "website/scripts/harness-web-assets.mjs", "website/scripts/precompress.mjs"),
    # test_release_workflow.py reads its own release workflow and Desktop's runners and signing inputs, and
    # test_windows_sign.py the signing action's inputs, through a path built from parts, which the scan cannot see.
    # app_list.rs holds its Linux app-list entry to the vectors every writer of it reads.
    "device-app": (".github/actions/windows-signing/action.yml", ".github/workflows/release-desktop.yml",
                   ".github/workflows/release-device.yml", "tests/fixtures/app-list-entry-vectors.json"),
    # The desktop files the phone's tests read: the words and helpers its tests compare; a desktop-only change to one once
    # failed only in a batch, two batches later (River, 2026-11-03). test_ci_plan's
    # test_every_desktop_file_the_phone_tests_read_selects_mobile scans mobile/test and fails on one missing here.
    # desk_write_bound_test.dart reads the desk write route's bounds and Desktop's copy of them.
    "mobile": ("backend/src/lib/desk.ts", "backend/src/routes/desk.ts", "backend/src/types/productHealthContract.ts",
               "backend/src/types/productUsage.ts", "cli/src/core/api.ts", "cli/src/engines/",
               # account_lines_test.dart holds an agent at work's line to the dial's (#6005).
               "cli/src/accounts/__fixtures__/lines.json",
               # The phone's dialog tests read the lines the daemon sends (#5694), and question_pane_whole_test.dart the
               # captures the computer's reader reads: cli/src/engines/'s above, and these.
               "cli/src/lib/dialogLines.ts", "cli/src/lib/__fixtures__/",
               "cli/src/lib/e2ee/applicationFrames.ts", "cli/src/lib/e2ee/core.ts", "cli/src/lib/engineLaunch.ts",
               # sign_in_copies_test.dart holds the phone's sign-in page check and catcher to the Desktop's, and
               # sign_in_page_test.dart the check to the daemon's pins (#5897).
               "cli/src/lib/engineSignIn.ts", "desktop/lib/accounts/redirect_catcher.dart",
               "desktop/lib/accounts/sign_in_page.dart",
               # agent_account_state_test.dart holds its switch reasons to the daemon's one list (#5993).
               "cli/src/lib/productUsageContract.ts",
               "cli/src/lib/productUsageSignals.ts", "cli/src/lib/relayFrames.ts", "cli/src/lib/shellProtocol.ts",
               "cli/src/lib/viewerFrames.ts", "cli/src/messages/wire.ts", "cli/src/sharing/protocol.ts",
               "daemons/banner.json", "daemons/frames.json", "daemons/plates.json", "daemons/roster.json",
               # #5910: the phone's log mask is held to the Desktop's.
               "desktop/lib/logging/redact.dart",
               # first_task_test.dart holds the first session's task and its folder's name to the Desktop's (#6137).
               "desktop/lib/core/project_folder.dart", "desktop/lib/state/first_arrival.dart",
               "desktop/lib/state/desk_sync.dart", "desktop/lib/widgets/engine_identity.dart",
               "docs/performance/"),
    # pty-checks also runs the CLI's ptyhost contract, which imports CLI code.
    # os-checks reads the CLI's dial ids (cli/src/cable/serial.ts), its version and the TUI it packages;
    # term/ by hand: the update fixture copies `git ls-files -- tui term`, which the scan cannot see.
    "os": ("cli/package.json", "cli/src/cable/serial.ts", "devices/harness-device/firmware/README.md", "docs/naming-system.md",
           "docs/terminology.md", "term/", "tui/"),
    "pty": ("cli/", "desktop/windows/runner/resources/app_icon.ico"),
    "store": DEPENDS["store"],
    # THIRD_PARTY_NOTICES.md: tui/src/main.rs includes ../THIRD_PARTY_NOTICES.md, which names a root file too.
    "tui": ("THIRD_PARTY_NOTICES.md", "cli/package.json", "os/network.py", "os/onboarding.py", "os/root/usr/bin/hn",
            "tests/fixtures/shared-pane-layouts.json"),
    # device-install.spec.ts holds the one-line installer's app-list entry to the vectors.
    # backend/src/lib/: its Hub contract specs import the backend's contract modules, named without an extension.
    # LISTING_FILES: what listings.spec.ts and agents-site.spec.ts read or check from outside website/ (above).
    "website": ("backend/src/lib/", "cli/packages/harness-mcp/", "cli/src/agentClient/accounts.ts", "cli/src/agentClient/commands.ts", "cli/src/agentClient/readUsage.ts", "cli/src/agentClient/switch.ts", "cli/src/lib/newCommand.ts",
                "cli/src/messages/command.ts", "desktop/lib/core/phone_app_links.dart",
                "docs/branding/app-logo/harness-app-icon-512.png",
                "tests/fixtures/app-list-entry-vectors.json", *LISTING_FILES),
    # windows.yml loads ci-plan.py, and with it local-checks.py and the Windows spec imports' list, for its spec list:
    # x64 alone, none is Windows-only.
    "windows-e2e": tuple(sorted(PLANNER_FILES)),
}
# Folders inside a suite's own component that its PR jobs never read: the CLI's typecheck and unit
# tests cover src/ (end to end runs elsewhere). backend/integration is read: backend-integration runs it.
# CrossReadTests fails when a file outside the folder refers into it.
# The Pro's are run by hand, with cli's packages or a model's: both ends of the cable, a tester's install, the training.
PRO_BY_HAND = tuple(f"devices/harness-pro/{path}" for path in (
    "firmware/test/real_cable.config.ts", "firmware/test/real_cable.spec.ts", "firmware/test/real_cable.ts",
    "scripts/test_chief_install.sh", "training/"))
NOT_READ = {"cli": ("cli/e2e/",), "firmware": PRO_BY_HAND, "pro": PRO_BY_HAND}
# Strings in a suite's files that name another directory's path but are not read by its PR jobs:
# test data, or a script run only by hand. {source: (why, {path the scan reports, or a folder "dir/" covering it})}.
# A folder covers the paths under it named from the repository root. A string that names no file (the scan reports its
# folder) is covered by itself, as the scan reads it ("desktop/My" of "desktop/My Harness.lnk"): an entry for the
# whole folder would hide every real read there. A relative read ("../../cli/x.ts") is a read whatever folder an entry
# names, but for two kinds. One that an entry names exactly as it is written ("../docs/station.md") is data while the
# path it may resolve to is no file or folder here: once it is, the scan finds it again. One that also names a path
# inside its file's own directory, which the scan then fails closed on, is covered by an entry naming exactly the
# outside path (the setup action's `../backend`, also beside it in .github/actions/).
NOT_READS = {
    ".github/actions/cli-e2e-setup/action.yml": ("the real backend, set up only for a job that asks (linux-e2e, which "
                                                 "declares backend/); dial-hosts does not", {"backend/"}),
    # cli-tests runs vitest on src/ only; these start the real backend with its installed prisma.
    **{source: ("end-to-end and local stack scripts, run by hand", {"backend/"})
       for source in ("cli/e2e/harness/realBackend.ts", "cli/scripts/box-claim-e2e.ts", "cli/scripts/local-stack-peer.ts",
                      "cli/scripts/remote-viewers-stack.ts", "cli/scripts/share-harness-e2e.ts")},
    "cli/scripts/upload-install-ps1.sh": ("the bucket's desktop/metadata.json named in a refusal; it reads no file "
                                          "there", {"desktop/metadata.json"}),
    # Each dial scenario has a small repository of its own, and its docs/ is not ours: every string as the scan reads it.
    # The held-out one keeps its folder, as its words stay unread by who writes the skill. The long-train files come with
    # the long sessions, the second pull request of #5688.
    **{f"cli/evals/dial-skill/{source}": ("test data: a file in the scenario's own repo", set(strings))
       for source, strings in {
           "scenarios.close-did-it-train-two.spec.ts": ("docs/opening.md",),
           "scenarios.held-close-dropped-one.spec.ts": ("docs/",),
           "scenarios.keep-partial-val-one.spec.ts": ("docs/fallowtern.md",),
           "scenarios.long-train-1.spec.ts": (
               "docs/calibration.md", "docs/faq.md", "docs/keepers.md", "docs/readings.md", "docs/sites/README.md",
               "docs/sites/gallowhill.md", "docs/sites/hagg-end.md", "docs/sites/nether-cleeve.md",
               "docs/stations.md", "../docs/station.md", "../docs/stations.md"),
           "scenarios.long-train-2.spec.ts": ("docs/archive.md", "docs/files.md", "docs/setters.md", "docs/style.md"),
           "scenarios.long-train-3.spec.ts": (
               "docs/esk.md", "docs/loggers.md", "docs/report.md", "docs/site.md", "docs/style.md"),
           "scenarios.long-train-4.spec.ts": (
               "docs/paper-size.md", "docs/paper-sizes.md", "docs/postage.md", "docs/prices.md", "docs/till.md",
               "../docs/paper-size.md", "../docs/paper-sizes.md"),
           "scenarios.long-train-6.spec.ts": ("docs/first-day.md", "docs/winter-calls.md"),
           "scenarios.long-train-7.spec.ts": ("docs/lending.md", "docs/printing.md"),
           "scenarios.long-train-8.spec.ts": (
               "docs/clouded-out.md", "docs/data.md", "docs/dome.md", "docs/joining.md", "docs/safety.md",
               "docs/style.md"),
           "scenarios/close-aside-val-one/scenario.json": ("docs/linen.md",),
           "scenarios/long-train-1/repo/scripts/links.js": ("docs/sites",),
           "scenarios/long-train-1/scenario.json": (
               "docs/keepers.md", "docs/sites/README.md", "docs/sites/gallowhill.md:", "docs/sites/hagg-end.md:",
               "docs/sites:", "../docs/station.md"),
           "scenarios/long-train-2/scenario.json": ("docs/files.md:9:", "docs/setters.md"),
           "scenarios/long-train-3/scenario.json": ("docs/site.md:",),
           "scenarios/long-train-4/scenario.json": ("../docs/paper-size.md",),
           "scenarios/long-train-8/repo/scripts/platform.js": ("docs/risk-assessment.md",),
       }.items()},
    "cli/src/engines/__fixtures__/other-runtime.golden.json": ("test data: a model name", {"provider/"}),
    "cli/src/lib/connectors/call.spec.ts": ("test data: files in a temporary home", {"docs/"}),
    "cli/src/lib/sessionSearch/turns.spec.ts": ("test data: a tool call's file path", {"desktop/"}),
    "cli/src/lib/handoffChangedFiles.spec.ts": ("test data: changed file names", {"docs/"}),
    "cli/src/lib/opencodeOneShot.spec.ts": ("test data: a model name", {"provider/"}),
    "cli/src/lib/runtimeProfile.spec.ts": ("test data: a model name", {"provider/"}),
    "cli/src/lib/transcriptReader.spec.ts": ("test data: a tool result's text", {"devices/"}),
    "companions/src/application/modelProfile.spec.ts": ("test data: a model name", {"provider/"}),
    "companions/src/memory/lessons/signals.spec.ts": ("test data: a test id", {"tests/"}),
    "desktop/tool/native_benchmark/connected_stack.mjs": ("a benchmark run by hand against the built CLI", {"cli/"}),
    "desktop/tool/test_test_flavor_isolation.py": ("a macOS check run by hand with the CLI's installed packages", {"cli/"}),
    "devices/harness-device/firmware/test/device_release_check.py": ("a release check run by hand that fingerprints the "
                                                                     "CLI's sources", {"cli/"}),
    "desktop/test/community_publish_test.dart": ("test data: a file in a temporary folder", {"docs/"}),
    "desktop/test/runtime_model_name_test.dart": ("test data: a model name", {"provider/"}),
    "mobile/lib/demo/sample_scripts.dart": ("demo transcript text", {"tests/"}),
    "mobile/test/runtime_model_name_test.dart": ("test data: a model name", {"provider/"}),
    "os/tests/build-update-fixture.py": ("the CLI bundle a hand-run build copies from its work folder", {"cli/"}),
    "pty/src/desktop/shortcut.rs": ("test data: a shortcut in a temporary user's Desktop folder, "
                                    "\"desktop/My Harness.lnk\" (#5407's repointed shortcuts)", {"desktop/My"}),
    "tui/src/runtime_model.rs": ("test data: a model name", {"provider/"}),
    # tui-test runs cargo test only (tui/tests/ holds no Rust tests); these read build output and installed packages.
    "tui/tests/local-first.py": ("a script run by hand against the built CLI (cli/dist)", {"cli/"}),
    "tui/tests/viewer-live.mjs": ("a script run by hand with the backend's installed prisma", {"backend/"}),
    "website/src/app/download/page.spec.tsx": ("test data: text the page must not show", {"desktop/"}),
    "website/src/app/hub/publish/page.spec.tsx": ("test data: a file in an upload", {"docs/"}),
}
# Inputs every suite shares (shared()): what runs every suite, and the rest of these folders, which keep their own
# selection: the planner's scripts, scripts/tests/ and GitHub's other settings. A change on main reruns everything after
# Update branch, and a PR that changes one never reuses (PR CI runs the PR's own planner and workflows).
SHARED_PREFIXES = (".github/", "scripts/")
LOCKS_AND_TOOLCHAINS = {
    "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "pnpm-workspace.yaml", "bun.lockb",
    "bun.lock", "Cargo.lock", "pubspec.lock", "go.sum", "go.mod", "go.work", "go.work.sum", "uv.lock", "poetry.lock",
    "Pipfile.lock", "Gemfile.lock", "Podfile.lock", "flake.lock", "gradle.lockfile", "composer.lock",
    ".nvmrc", ".node-version", ".tool-versions", ".python-version", ".ruby-version", ".go-version",
    "rust-toolchain", "rust-toolchain.toml", ".fvmrc", ".flutter-version", "global.json",
}


def git(root, *args):
    return subprocess.check_output(["git", *args], cwd=root, stderr=subprocess.PIPE, timeout=120).decode().strip()


def sha(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{40}", value):
        raise ValueError("CI requires a full immutable Git SHA")
    return value


def owners(path):
    """The suites whose own files include this path: its component's, and ALSO's and SUBCOMPONENTS' extras."""
    suite = COMPONENTS.get(path.split("/", 1)[0])
    scopes = {suite} if suite else set()
    scopes |= {also for prefix, also in ALSO.items() if path.startswith(prefix)}
    scopes |= {extra for prefix, extra in SUBCOMPONENTS.items() if path.startswith(prefix)}
    return scopes


def windows_docs(path):
    """Docs and images in windows-e2e's folders: nothing windows.yml builds or runs reads them."""
    return path.endswith((".md", ".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp"))


def windows_only(path):
    """Code that runs on Windows alone, where windows-e2e's arm64 leg tests what its x64 leg does not."""
    return not windows_docs(path) and (
        # The host's crate, the terminal it builds on (term/, and the vendored one in tui/vendor/), the serial bridge.
        path.startswith(("pty/", "term/", "tui/vendor/", "serial/", "cli/src/lib/ptyHost", "cli/scripts/windows-ci/"))
        or PurePosixPath(path).name == "install.ps1"
        # The runtime pin: windows.yml's jobs set up Node from it, and fetch the Windows Node the install ships by it.
        or path in {".github/workflows/windows.yml", "cli/vitest.e2e.windows.config.ts",
                    "cli/scripts/windows-install-manifest.mjs", ".node-version"}
        # The Store's pipe script: check-install.ps1 runs it against the installed daemon.
        or path.startswith("store/tools/windows-ci/")
        # A file's own name, not a folder's (cli/src/lib/windows/ runs x64 alone), in the code its specs and the dial's
        # end to end run: arm64 adds about 27 runner-minutes a run.
        or (path.startswith(("cli/src/", "cli/e2e/")) and re.search(r"[wW]indows", PurePosixPath(path).name) is not None))


def windows_e2e(path):
    """What windows-e2e tests: Windows-only code, cross-platform code with win32 branches that broke only on Windows
    (#4513: the devices, the cable, the engines' hook scripts, the dial plugins), the flasher windows.yml runs, its
    specs with what they import and the modules they test, the inbox follower its install check runs, what says what
    an engine's command does, the Store's pipe test with what it imports,
    and the dial desk bundle dialWindowsTools.e2e.ts builds and runs, with the harness and the testing helpers it and
    windows.yml's e2e config run, and what that config's files drive through the daemon they start."""
    return windows_only(path) or not windows_docs(path) and (
        path.startswith(("cli/src/lib/windows/", "cli/src/devices/", "cli/src/cable/", "cli/hook/",
                         "website/src/app/flash-circle.ps1/", "cli/scripts/windows-dial-e2e/"))
        or re.match(r"plugins/harness-device[^/]*/", path) is not None
        or path in WINDOWS_SPEC_MODULES or path in WINDOWS_E2E_HARNESS_PATHS or path in WINDOWS_STORE_PIPE_PATHS
        or path in WINDOWS_FOLLOWER_PATHS or path in WINDOWS_ENGINE_PATHS or path in WINDOWS_SPEC_IMPORTS
        or any(covers(spec, path) for spec in WINDOWS_SPECS)
        or any(covers(entry, path) for entries in WINDOWS_E2E_DRIVES.values() for entry in entries))


def listed(entry, path):
    """covers(), and a "*" in the entry's last name matching within that name."""
    folder, _, name = entry.rpartition("/")
    return covers(entry, path) or ("*" in name and str(PurePosixPath(path).parent) == folder
                                   and fnmatch.fnmatchcase(PurePosixPath(path).name, name))


def linux_e2e_file(path):
    """A CLI e2e file linux-e2e runs when a PR adds or modifies it."""
    return (path.startswith("cli/e2e/") and path.endswith(".e2e.ts") and path not in LINUX_E2E_NEVER
            and not dial_hosts_path(path))


def linux_e2e_canary_path(path):
    """What linux-e2e runs its canary for."""
    return any(listed(entry, path) for entry in LINUX_E2E_CANARY_PATHS)


def linux_e2e_orca_path(path):
    """What linux-e2e runs LINUX_E2E_ORCA_FILES for."""
    return path in LINUX_E2E_ORCA_PATHS


def linux_e2e_hook_wait_path(path):
    """What linux-e2e runs LINUX_E2E_HOOK_WAIT_FILES for."""
    return path in LINUX_E2E_HOOK_WAIT_PATHS


def linux_e2e_app_eval_path(path):
    """What linux-e2e runs LINUX_E2E_APP_EVAL_FILES for."""
    return any(listed(entry, path) for entry in LINUX_E2E_APP_EVAL_PATHS)


def linux_e2e_dial_card_path(path):
    """What linux-e2e runs LINUX_E2E_DIAL_CARD_FILES for."""
    return path in LINUX_E2E_DIAL_CARD_PATHS


def linux_e2e_dial_needs_path(path):
    """What linux-e2e runs LINUX_E2E_DIAL_NEEDS_FILES for."""
    return path in LINUX_E2E_DIAL_NEEDS_PATHS


def linux_e2e_dial_usage_path(path):
    """What linux-e2e runs LINUX_E2E_DIAL_USAGE_FILES for."""
    return path in LINUX_E2E_DIAL_USAGE_PATHS


def linux_e2e_dial_stop_look_path(path):
    """What linux-e2e runs LINUX_E2E_DIAL_STOP_LOOK_FILES for."""
    return path in LINUX_E2E_DIAL_STOP_LOOK_PATHS


def linux_e2e_hardware_watch_path(path):
    """What linux-e2e runs LINUX_E2E_HARDWARE_WATCH_FILES for."""
    return path in LINUX_E2E_HARDWARE_WATCH_PATHS


def dial_hosts_path(path):
    """What the dial-hosts job runs: its files (a "*" stays within e2e/, as Vitest's glob does), adapters and helpers."""
    return any(listed(entry, path) for entry in (*DIAL_HOST_FILES, *DIAL_HOST_PATHS))


def e2e_owners(path):
    """The end-to-end suites whose own paths include this path."""
    suites = {"windows-e2e"} if windows_e2e(path) else set()
    if (linux_e2e_file(path) or linux_e2e_canary_path(path) or linux_e2e_orca_path(path)
            or linux_e2e_hook_wait_path(path) or linux_e2e_app_eval_path(path) or linux_e2e_dial_card_path(path)
            or linux_e2e_dial_needs_path(path) or linux_e2e_dial_usage_path(path)
            or linux_e2e_dial_stop_look_path(path) or linux_e2e_hardware_watch_path(path)):
        suites.add("linux-e2e")
    if dial_hosts_path(path):
        suites.add("dial-hosts")
    # No Device job reads the docs or runs the release scripts' Python tests (device-app-checks runs those).
    if not path.endswith(".md") and not listed("device-app/scripts/test_*.py", path):
        suites |= {suite for suite, entries in DEVICE_APP_PATHS.items() if any(listed(entry, path) for entry in entries)}
    return suites


def owns(suite, path):
    """Whether the path is one of the suite's own files. Only an end-to-end suite reads the path lists: the cross-read
    scan asks for every file, and they made a unit suite's scan half again as slow."""
    return suite in owners(path) or (suite in E2E and suite in e2e_owners(path))


def select(paths, present=None):
    """Each changed path runs its owners' suites, the end-to-end suites whose own paths include it, and every suite
    that declares reading it (PR_READS); a path a suite owns, a component or an end-to-end one, runs the cross-read
    scan too. linux-e2e runs an e2e file only when the diff leaves it in the tree (present: the paths it adds or
    modifies; None, all of them), its canary for any change to what it runs for, and the Orca files, hookWait's, the
    dial app eval's, the dial's cards', their Needs you rows', their counts', the Stop look's and the hardware watch's
    for any change to what they cover."""
    selected, reasons = set(), {}
    for path in paths:
        if not isinstance(path, str) or not path or path.startswith("/") or ".." in path.split("/"):
            raise ValueError("invalid changed path")
        own = owners(path)
        scopes = own | e2e_owners(path) | {
            suite for suite, entries in PR_READS.items() if any(covers(entry, path) for entry in entries)}
        if (own | e2e_owners(path)) - {"cross-read-scan"}:
            scopes.add("cross-read-scan")
        if present is not None and path not in present and not (linux_e2e_canary_path(path) or linux_e2e_orca_path(path)
                                                                 or linux_e2e_hook_wait_path(path)
                                                                 or linux_e2e_app_eval_path(path)
                                                                 or linux_e2e_dial_card_path(path)
                                                                 or linux_e2e_dial_needs_path(path)
                                                                 or linux_e2e_dial_usage_path(path)
                                                                 or linux_e2e_dial_stop_look_path(path)
                                                                 or linux_e2e_hardware_watch_path(path)):
            scopes.discard("linux-e2e")
        selected |= scopes
        reasons[path] = sorted(scopes)
    return selected, reasons


CI_WORKFLOW = ".github/workflows/ci.yml"
# What runs every suite, compared case-folded, and upper-cased then folded too: elsewhere the planner compares paths
# exactly, and a runner's file system may not, some by simple upper case (a dotless i uppercases to I).
# The root's Git files: they change what every job's checkout holds (line endings, submodules) or counts as untracked. A
# .gitattributes at any depth changes the line endings of its folder's files, which any job may check out.
# .node-version is the Node every Node job sets up (test_node_pin.py): a new one is every suite's to pass.
EVERY_SUITE_FILES = frozenset({
    "makefile", "gnumakefile", ".gitattributes", ".gitignore", ".gitmodules", ".node-version"})
# A run that changes these defines its own jobs; make merge-pr refuses such a PR by the same list.
WORKFLOW_FOLDERS = (".github/workflows/", ".github/actions/")
EVERY_SUITE_FOLDERS = ("scripts/", *WORKFLOW_FOLDERS)


def folded(path):
    """The path case-folded, and upper-cased then folded."""
    return path.casefold(), path.upper().casefold()


def runs_every_suite(path):
    """Whether a change to the path runs every suite: anything under scripts/, .github/workflows/ or .github/actions/,
    and the root's make and Git files and its Node pin, in any letter case, but the planner's own scripts and
    scripts/tests/, exactly so named, which keep their own selection (scripts/tests/ runs in process checks; ALSO selects
    the job that runs one of its files). A .gitattributes at any depth, in any letter case, runs every suite too."""
    if path in PLANNER_FILES or path.startswith("scripts/tests/"):
        return False
    return any(name in EVERY_SUITE_FILES or name.startswith(EVERY_SUITE_FOLDERS)
               or name.rpartition("/")[2] == ".gitattributes" for name in folded(path))


def shared(path):
    """Why the path is an input every suite shares, or None: a change that runs every suite, or the rest of .github/
    and scripts/, in any letter case."""
    if runs_every_suite(path):
        return "a change that runs every suite"
    if any(name.startswith(SHARED_PREFIXES) for name in folded(path)):
        return "the planner, a script's test or a GitHub setting"
    return None


def covers(entry, path):
    return path == entry or (entry.endswith("/") and path.startswith(entry))


def inert(path):
    """Paths no suite reads: the docs (except the posters desktop shows) and top-level notes."""
    return ((path.startswith("docs/") and not path.startswith("docs/images/"))
            or ("/" not in path and path.endswith(".md")))


def shared_input(path):
    """Why a changed path invalidates every suite, or None."""
    reason = shared(path)
    if reason:
        return reason
    if PurePosixPath(path).name in LOCKS_AND_TOOLCHAINS:
        return "lockfile or toolchain pin"
    if not owners(path) and not inert(path):
        return "outside every component"
    return None


def reads(suite, path, inputs=None):
    """Whether the suite reads this path: its own files, or its inputs (DEPENDS for reuse; PR_READS for selection)."""
    own = owns(suite, path) and not any(covers(skip, path) for skip in NOT_READ.get(suite, ()))
    return own or any(covers(entry, path) for entry in (DEPENDS if inputs is None else inputs).get(suite, ()))


def changed_paths(root, old, new, present_only=False):
    """The paths new changes from old; present_only, those it adds or modifies (a rename is a deletion and an addition)."""
    present = ["--diff-filter=d"] if present_only else []
    changed = subprocess.check_output(["git", "diff", "--no-renames", "--name-only", "-z", *present, old, new], cwd=root,
                                      timeout=120)
    # A path git holds need not be UTF-8: it decodes as is, and refused() names the rule it breaks.
    return sorted(p.decode(errors="surrogateescape") for p in changed.split(b"\0") if p)


def is_ancestor(root, old, new):
    return subprocess.run(["git", "merge-base", "--is-ancestor", old, new], cwd=root, stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL, timeout=120).returncode == 0


def update_parents(root, head, base):
    """The passed head and main commit that GitHub's Update branch merged, or ValueError."""
    parents = git(root, "rev-list", "--parents", "-n", "1", head).split()[1:]
    if len(parents) != 2:
        raise Rerun("head is not a merge of main into an earlier head")
    passed, main = (sha(value) for value in parents)
    if not is_ancestor(root, main, base):
        raise Rerun("the merged main commit is not on the base branch")
    return passed, main


def own_shared_change(root, head, base):
    """A shared input this PR itself changes (its own CI runs its own planner), or None."""
    own = changed_paths(root, git(root, "merge-base", base, head), head)
    return next((path for path in own if shared(path)), None)


# A changed path the job summary's Markdown may name.
PLAIN_PATH = re.compile(r"[A-Za-z0-9_./-]+")
# A ~ then a digit in a part of a path: the shape of a Windows short name. A / is no digit, so a search of the whole
# path finds it in any part.
SHORT_NAME = re.compile(r"~[0-9]")


def shown(path):
    """A changed path as a reason names it: the job summary writes reasons into its Markdown, and git allows backticks
    and newlines in a path."""
    return path if PLAIN_PATH.fullmatch(path) else "a path of other characters"


def names_on(path):
    """Each folder on the path, then the path."""
    parts = path.split("/")
    return ["/".join(parts[:end]) for end in range(1, len(parts) + 1)]


def refused(paths, tracked):
    """Why a PR or merge group's plan fails, or None: each changed path is printable ASCII, no part of it holds ~ then a
    digit (a Windows short name's shape), and each the head's tree (tracked) holds, and each folder on it, is the only
    one of the tree's paths and folders with its name when letter case is ignored. A deleted path is not in the tree,
    and a case rename leaves only its new name."""
    for path in paths:
        if not (path.isascii() and path.isprintable()):
            return "a changed path is not plain ASCII"
        if SHORT_NAME.search(path):
            return "a changed path has a part with ~ then a digit"
    tracked = set(tracked)
    present = [path for path in paths if path in tracked]
    if not present:
        return None
    # Each name of the changed paths, in each of its folded forms, with every spelling the tree gives that form: folded
    # as the every-suite rule folds, so the check holds for a tracked path that is not ASCII.
    spellings = {form: set() for path in present for name in names_on(path) for form in folded(name)}
    for path in tracked:
        for name in names_on(path):
            for form in folded(name):
                if form in spellings:
                    spellings[form].add(name)
    for path in present:
        if any(len(spellings[form]) > 1 for name in names_on(path) for form in folded(name)):
            return "a changed path matches another tracked path when letter case is ignored: " + shown(path)
    return None


def tree_paths(root, commit):
    """Every path the commit's tree holds."""
    listed = subprocess.check_output(["git", "ls-tree", "-r", "--name-only", "-z", commit], cwd=root, timeout=120)
    return [path.decode(errors="surrogateescape") for path in listed.split(b"\0") if path]


def reuse_blocker(root, suite, origin, head):
    """(scope, reason) when the result tested at origin cannot stand for head; scope "all" or "suite"."""
    if not is_ancestor(root, origin, head):
        return "suite", f"its recorded run tested {origin[:12]}, which is not an ancestor of this head"
    paths = changed_paths(root, origin, head)
    for path in paths:
        reason = shared_input(path)
        if reason:
            return "all", f"main changed {shown(path)} ({reason})"
    touched = [path for path in paths if reads(suite, path)]
    if touched:
        more = f" and {len(touched) - 1} more" if len(touched) > 1 else ""
        return "suite", f"main changed its input {shown(touched[0])}{more}"
    return None, "; ".join(map(shown, paths[:3])) + (f" and {len(paths) - 3} more" if len(paths) > 3 else "")


REUSE_LOOKUP_SECONDS = 60


class Rerun(ValueError):
    """A deliberate refusal to reuse: its message is the receipt's reason."""


REUSE_ERRORS = (OSError, RuntimeError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError,
                zipfile.BadZipFile, json.JSONDecodeError)


BATCH_MEMBERS_MAX = 40


def batch_members(root, head, base):
    """The tested heads a batch branch merged, in merge order: read from its own merges, never from the PR's text.

    Every commit on the head's first-parent line down to the base branch is a two-parent merge; its second parent is a
    member PR's tested head, or a main commit merged again, which brings only main's commits."""
    members, commit = [], head
    for _ in range(BATCH_MEMBERS_MAX + 1):
        if is_ancestor(root, commit, base):
            break
        parents = git(root, "rev-list", "--parents", "-n", "1", commit).split()[1:]
        if len(parents) != 2:
            raise Rerun(f"{commit[:12]} on its first-parent line is not a merge and not on the base branch")
        first, second = (sha(value) for value in parents)
        if not is_ancestor(root, second, base) and second not in members:
            members.append(second)
        commit = first
    else:
        raise Rerun(f"its first-parent line has more than {BATCH_MEMBERS_MAX} merges before the base branch")
    if not members:
        raise Rerun("it merges no member PR")
    return members[::-1]


def reuse_sources(root, head, base):
    """The commits whose passed runs may stand for this head's components, and how they were found: the passed head of
    GitHub's Update branch (its second parent is a main commit), or the member heads a batch branch merged."""
    parents = git(root, "rev-list", "--parents", "-n", "1", head).split()[1:]
    if len(parents) == 2 and is_ancestor(root, sha(parents[1]), base):
        passed, main = update_parents(root, head, base)
        return [passed], dict(kind="update", passed_head=passed, main_parent=main)
    members = batch_members(root, head, base)
    return members, dict(kind="batch", members=members)


def passed_receipt(evidence, commit):
    """The exact passed ci/required run of a tested commit, or ValueError."""
    gate = evidence.passed_gate(commit)
    receipt = gate["receipt"]
    if receipt["source_sha"] != commit or receipt["status"] != "passed":
        raise ValueError("the passed head's ci/required receipt names another source")
    return gate


def run_origin(evidence, commit, gate, suite):
    """Where a passed run's result for this suite was proved: the run itself, or the run it reused (an earlier one)."""
    receipt = gate["receipt"]
    earlier = receipt.get("reused") or {}
    if suite in earlier:
        record = earlier[suite]
        origin, run_id, attempt = sha(record["origin_sha"]), record["run_id"], record["run_attempt"]
        found = evidence.ran(origin, run_id, attempt, suite)
        return origin, run_id, attempt, found["tree"], found["url"]
    return commit, gate["run_id"], gate["run_attempt"], receipt["source_tree"], gate["url"]


def plan_reuse(root, head, base, suites, evidence):
    """Reuse what an exact passed ci/required run proved, for suites nothing else in this head changed the inputs of.

    After Update branch the run is the passed head's; in a batch PR, a member PR's (task #2720). Fails closed: any doubt
    or unreadable evidence leaves the suite, or every suite, to run as before."""
    reuse = dict(status="none", reason=None, passed_head=None, main_parent=None, rerun={})
    reused = {}
    try:
        if evidence is None:
            raise Rerun("no CI evidence reader")
        origins, source = reuse_sources(root, head, base)
        reuse.update(source)
        changed = own_shared_change(root, head, base)
        if changed:
            raise Rerun(f"this PR changes {shown(changed)}, which its own CI run reads")
        probed = {}
        if source["kind"] == "update":
            try:
                probed[origins[0]] = passed_receipt(evidence, origins[0])
            except REUSE_ERRORS:
                # A batch PR that merged main again: its earlier head never ran alone, but its members did.
                try:
                    origins = batch_members(root, head, base)
                    reuse.update(kind="batch", members=origins, passed_head=None, main_parent=None)
                except Rerun:
                    pass
        batch = reuse["kind"] == "batch"
        gates, unread = [], {}
        for commit in origins:
            if not batch:
                # An update has one source: doubt reruns all.
                gates.append((commit, probed[commit] if commit in probed else passed_receipt(evidence, commit)))
                continue
            try:
                gates.append((commit, passed_receipt(evidence, commit)))
            except REUSE_ERRORS as error:
                # Its changes stay in every other member's diff to the head: it is only no candidate.
                unread[commit] = str(error) or type(error).__name__
        if batch and not gates:
            raise Rerun("no member's passed run could be verified: " + "; ".join(f"{c[:12]}: {e}" for c, e in unread.items()))
        for suite in sorted(suites):
            reasons = []
            for commit, gate in gates:
                if suite not in gate["receipt"]["suites"]:
                    reasons.append(f"member {commit[:12]}'s run did not run it" if batch else "the passed head's run did not run it")
                    continue
                if batch:
                    try:
                        origin, run_id, attempt, tree, url = run_origin(evidence, commit, gate, suite)
                    except REUSE_ERRORS as error:
                        reasons.append(f"member {commit[:12]}'s earlier run could not be verified: {str(error) or type(error).__name__}")
                        continue
                else:
                    origin, run_id, attempt, tree, url = run_origin(evidence, commit, gate, suite)
                scope, reason = reuse_blocker(root, suite, origin, head)
                if scope == "all":
                    raise Rerun(reason)
                if scope == "suite":
                    reasons.append(reason)
                    continue
                why = (f"passed in run {run_id} on {origin[:12]}, merged here as member {commit[:12]}; nothing else in the "
                       f"batch or on main changes its inputs ({reason})" if batch else
                       f"passed in run {run_id} on {origin[:12]}; main's new commits change none of its inputs ({reason})")
                reused[suite] = dict(origin_sha=origin, origin_tree=sha(tree), run_id=run_id, run_attempt=attempt, run_url=url,
                                     reason=why)
                break
            else:
                reasons += [f"member {c[:12]}'s passed run could not be read: {e}" for c, e in unread.items()]
                reuse["rerun"][suite] = "; ".join(reasons)
    except Rerun as refusal:
        return {}, dict(reuse, rerun={}, reason=str(refusal))
    except REUSE_ERRORS as error:
        return {}, dict(reuse, rerun={}, reason=f"earlier evidence could not be verified: {str(error) or type(error).__name__}")
    whence = "the batch's member runs" if reuse.get("kind") == "batch" else "the passed head's run"
    reuse.update(status="applied" if reused else "none", reason=f"reused {len(reused)} of {len(suites)} suites from {whence}")
    return reused, reuse


# Literal relative paths into another top-level directory ("../backend/x.ts", "../../tests/fixtures/").
SOURCE_FILE = re.compile(r"\.(ts|tsx|mts|cts|js|mjs|cjs|dart|rs|py|sh|go|c|h|cc|cpp|kt|swift|toml|yaml|yml|json|gradle|cmake)$"
                         r"|(^|/)(Makefile|CMakeLists\.txt|Dockerfile)$")
RELATIVE_READ = re.compile(r"(?<![\w/.-])((?:\.\./)+)([A-Za-z0-9_.-]+(?:/[^'\"`\s$(){}<>,;]*)?)")
# A quoted path from the repository root ("ROOT / 'cli/src/cable/serial.ts'", "join(repo, 'backend/src/')").
QUOTED_PATH = re.compile(r"""(?<![\w/.-])['"](?!\.\.?/)([A-Za-z0-9_.-]+/[^'"`\s$(){}<>,;*]*)""")
COMMENT_LINE = ("//", "#", "*", "/*", "<!--")


def undeclared_reads(root, suite, known_paths=(), inputs=None):
    """Files of this suite that name another directory's path without an entry in inputs (DEPENDS): [(source, target)].

    Run on a full checkout (the merge helper's, before accepting reuse; or locally). A read the scan
    cannot see (a path built from parts) belongs in DEPENDS by hand. known_paths count as existing:
    the helper passes every path main changed, deletions included, so a read of a deleted file stays a read."""
    listed = subprocess.check_output(["git", "ls-files", "-z"], cwd=root, timeout=60).decode().split("\0")
    sources = {path for path in listed if path}
    tracked = sources | set(known_paths)
    folders = {str(PurePosixPath(path).parent) for path in tracked}
    folders |= {str(parent) for folder in list(folders) for parent in PurePosixPath(folder).parents}
    tops = {path.split("/", 1)[0] for path in tracked if "/" in path}
    found = []
    for source in sorted(sources):
        if not SOURCE_FILE.search(source) or "/evidence/" in source or not owns(suite, source):
            continue
        try:
            text = (Path(root) / source).read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            if not os.path.lexists(Path(root) / source):
                # A sparse checkout lists files it does not hold: skipping them would report no read.
                raise ValueError(f"the cross-read scan needs a full checkout; {shown(source)} is not in it") from None
            continue
        top = source.split("/", 1)[0]
        if not reads(suite, source, inputs):
            continue  # In a folder this suite skips; what it refers to is read only if a read file says so.

        def existing(target):
            """The tracked file or folder ("dir/") a path names, trimmed to what exists; or None."""
            known = target
            while known not in tracked and known not in folders and "/" in known:
                known = known.rsplit("/", 1)[0]
            if known not in tracked and known not in folders:
                return None
            return known + "/" if known in folders else known

        data = NOT_READS.get(source, ("", set()))[1]
        code = "\n".join("" if line.lstrip().startswith(COMMENT_LINE) else line for line in text.splitlines())
        for match in RELATIVE_READ.finditer(code):
            relative = match.group(1) + match.group(2)
            targets = []
            for start in (str(PurePosixPath(source).parent), top):  # beside the file, or from its package root
                resolved = os.path.normpath(os.path.join(start, relative)).replace(os.sep, "/")
                if not resolved.startswith("../") and resolved not in {".", ".."}:
                    targets.append(resolved)
            # Inside its own directory (an existing file or folder there): an internal path, unless it
            # reaches into a folder this suite's jobs skip.
            inside = [t for t in targets if t.split("/", 1)[0] == top
                      and (t in tracked or t in folders or str(PurePosixPath(t).parent) in folders)]
            if inside:
                known = existing(inside[0])
                if known and not reads(suite, known + "x" if known.endswith("/") else known, inputs):
                    found.append((source, known))
                # Fail closed when the other reading names a real path too: a look-alike file inside the
                # component (which the PR controls) must not hide a read of another directory.
                for target in targets:
                    if target.split("/", 1)[0] != top and (target in tracked or target in folders):
                        known = target + "/" if target in folders else target
                        probe = known + "x" if known.endswith("/") else known
                        if known not in data and not shared_input(probe) and not reads(suite, probe, inputs):
                            found.append((source, known))
                continue
            # A string an entry names exactly is data only while nothing here has the path it may resolve to.
            if relative in data and not any(target in tracked or target in folders for target in targets):
                continue
            for target in targets:
                if target.split("/", 1)[0] == top:
                    continue
                known = existing(target)
                if known is None:
                    continue  # Names nothing in this repository (a URL path, a generated file).
                # A folder read (a path built at run time) needs the whole folder declared.
                probe = known + "x" if known.endswith("/") else known
                if not shared_input(probe) and not reads(suite, probe, inputs):
                    found.append((source, known))
                break

        # Paths named from the repository root, on lines that are not comments.
        for match in QUOTED_PATH.finditer(code):
            target = os.path.normpath(match.group(1)).replace(os.sep, "/")
            if target.split("/", 1)[0] not in tops or target.split("/", 1)[0] == top:
                continue
            # The same path inside its own directory or beside the file ("OS / 'tests/x.py'") is internal,
            # but only when the repository root has no such path: an ambiguous path counts as a read.
            if target not in tracked and target not in folders and any(
                    f"{start}/{target}" in tracked or f"{start}/{target}" in folders
                    for start in (top, str(PurePosixPath(source).parent))):
                continue
            known = existing(target)
            # An entry covers the path the scan reports, or the string itself: one naming no file there is trimmed to
            # its folder, which an entry covering all of it would leave every real read of that folder unseen.
            if known is None or any(covers(entry, known) or entry == target for entry in data):
                continue
            probe = known + "x" if known.endswith("/") else known
            if not shared_input(probe) and not reads(suite, probe, inputs):
                found.append((source, known))
    return sorted(set(found))


def verify_reuse(root, receipt, base, evidence):
    """Re-derive a receipt's reused results from Git and the exact runs they name, or raise ValueError.

    The merge helper runs this from main's copy of the planner: PR CI ran the PR's own copy."""
    head = sha(receipt.get("source_sha"))
    if git(root, "rev-parse", "HEAD") != head or git(root, "status", "--porcelain", "--untracked-files=normal"):
        raise ValueError("reused results are verified only in a clean checkout of the reviewed head")
    reused = check_reused_records(receipt.get("reused"), receipt.get("suites") or [], head, receipt.get("event"))
    if not reused:
        return {}
    reuse = receipt.get("reuse")
    if not isinstance(reuse, dict):
        raise ValueError("reused results name no update merge or batch")
    try:
        if reuse.get("kind") == "batch":
            if reuse.get("members") != batch_members(root, head, base):
                raise ValueError("reused results name other members than the batch head's merges")
        elif (reuse.get("passed_head"), reuse.get("main_parent")) != update_parents(root, head, base):
            raise ValueError("reused results name other parents than the head's update merge")
    except Rerun as refusal:
        raise ValueError(f"reused results refused: {refusal}") from None
    changed = own_shared_change(root, head, base)
    if changed:
        raise ValueError(f"reused results refused: this PR changes {shown(changed)}, which its own CI run reads")
    for suite, record in sorted(reused.items()):
        found = evidence.ran(record["origin_sha"], record["run_id"], record["run_attempt"], suite)
        if found["tree"] != record["origin_tree"]:
            raise ValueError(f"reused {suite} names another tree than its run tested")
        if found["url"] != record["run_url"]:
            raise ValueError(f"reused {suite} names another link than its run")
        scope, reason = reuse_blocker(root, suite, record["origin_sha"], head)
        if scope:
            raise ValueError(f"reused {suite} refused: {reason}")
        # The planner ran in a sparse checkout; this full one shows reads DEPENDS is missing.
        changed = changed_paths(root, record["origin_sha"], head)
        for source, target in undeclared_reads(root, suite, changed):
            hit = next((path for path in changed if covers(target, path)), None)
            if hit:
                raise ValueError(f"reused {suite} refused: {shown(source)} reads {shown(target)}, which main changed "
                                 f"({shown(hit)}), "
                                 "and DEPENDS in scripts/ci-plan.py does not declare it; push a commit to run it again")
    return reused


def main_planner(root, base):
    """main's copy of this planner, loaded from the reviewed base commit rather than the PR checkout: make merge-pr's
    path refusal, suite selection, run check and reuse verification all follow main's plan, never the PR's."""
    try:
        with tempfile.TemporaryDirectory(prefix="main-ci-plan-") as folder:
            names = ["ci-plan.py", "record-ci-validation.py"]
            # Older reviewed bases predate the local-receipt module and the Windows spec imports' list.
            names += [name for name in ("local-checks.py", WINDOWS_SPEC_IMPORTS_FILE)
                      if git(root, "ls-tree", sha(base), "--", f"scripts/{name}")]
            for name in names:
                data = subprocess.check_output(["git", "show", f"{sha(base)}:scripts/{name}"], cwd=root,
                                               stderr=subprocess.PIPE, timeout=15)
                (Path(folder) / name).write_bytes(data)
            spec = importlib.util.spec_from_file_location("main_ci_plan", Path(folder) / "ci-plan.py")
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
        if not callable(getattr(module, "verify_reuse", None)) or not callable(getattr(module, "GitHubEvidence", None)):
            raise ValueError("no verify_reuse")
    except Exception as error:  # Any failure to load main's verifier refuses reuse; nothing else depends on it.
        raise ValueError(f"main's planner cannot verify reused results ({type(error).__name__})") from None
    return module


# The ref each workflow a pull_request run references carries (ci.yml calls windows.yml and others): GitHub's merge of
# the PR, whose workflows the run took.
PR_MERGE_REF = re.compile(r"refs/pull/([1-9][0-9]*)/merge")


def pr_merge(client, root, run, base):
    """The number of the PR whose merge a pull_request run tested: GitHub's commit of the run's head merged into a
    commit base holds in root, else ValueError. GitHub takes the run's workflows from that merge: one into another
    branch ran that branch's ci.yml, whose jobs and receipt may be anything."""
    refs = run.get("referenced_workflows")
    # Only the repository's own workflows come from the merge: another repository's names its own ref. ci.yml calls at
    # least one, each by its local path (test_queue_validated_pr).
    own = f"{client.repository}/.github/workflows/".lower()
    named = ({(str(entry.get("ref")), str(entry.get("sha"))) for entry in refs
              if str(entry.get("path")).lower().startswith(own)}
             if isinstance(refs, list) and all(isinstance(entry, dict) for entry in refs) else set())
    ref, merge = next(iter(named)) if len(named) == 1 else ("", "")
    number = PR_MERGE_REF.fullmatch(ref)
    if not number or not is_sha(merge):
        raise ValueError(f"run {run['id']} does not name one PR merge commit it tested")
    # GitHub drops a PR's test merge in time: gh then fails the read.
    try:
        commit = client.api(f"git/commits/{merge}")
    except RuntimeError:
        commit = None
    if not isinstance(commit, dict):
        raise ValueError(f"run {run['id']}'s merge commit cannot be read")
    parents = commit.get("parents")
    parents = ([parent.get("sha") if isinstance(parent, dict) else None for parent in parents]
               if isinstance(parents, list) else [])
    if commit.get("sha") != merge or len(parents) != 2 or not is_sha(parents[0]) or parents[1] != run["head_sha"]:
        raise ValueError(f"run {run['id']}'s merge commit is not its head merged into one commit")
    # A commit the clone lacks is refused too: make merge-pr's clone fetches none here.
    if not is_ancestor(root, parents[0], base):
        raise ValueError(f"run {run['id']} tested its head merged into {parents[0][:12]}, which is not on the base "
                         "branch")
    return int(number[1])


def read_receipt(client, run):
    """The ci/required receipt of one passed automatic CI run, checked for its identity and reuse records but not its
    job results: (receipt, artifact, archive). make merge-pr checks those against GitHub's own job record."""
    ci.check_run(run, client.repository, run["id"])
    if run.get("event") not in {"pull_request", "merge_group"}:
        raise ValueError("only automatic PR or merge-group CI can authorize queued integration")
    jobs = client.pages(f"actions/runs/{run['id']}/jobs?filter=latest", "jobs")
    gates = [j for j in jobs if j["name"] == "ci/required"]
    if (len(gates) != 1 or gates[0].get("head_sha") != run["head_sha"]
            or gates[0].get("status") != "completed" or gates[0].get("conclusion") != "success"):
        raise ValueError("automatic required CI gate did not pass")
    artifacts = client.pages(f"actions/runs/{run['id']}/artifacts", "artifacts")
    matches = [a for a in artifacts if a.get("name") == "ci-required"]
    if len(matches) != 1 or matches[0].get("size_in_bytes", 65537) > 65536:
        raise ValueError("expected one bounded required-gate receipt")
    artifact = matches[0]
    archive = client.command("api", f"repos/{client.repository}/actions/artifacts/{artifact['id']}/zip", binary=True)
    receipt = ci.summary_contents(artifact, archive, run, "ci-required")
    commit = client.api(f"git/commits/{run['head_sha']}")
    if (commit.get("sha") != run["head_sha"] or receipt.get("schema") != 1
            or receipt.get("kind") != "ci-required" or receipt.get("status") != "passed"
            or receipt.get("source_sha") != run["head_sha"] or receipt.get("event") != run["event"]
            or receipt.get("source_tree") != commit.get("tree", {}).get("sha")
            or receipt.get("run_id") != run["id"] or receipt.get("run_attempt") != gates[0].get("run_attempt")):
        raise ValueError("required-gate receipt has inconsistent source or run identity")
    suites = receipt.get("suites")
    if not isinstance(suites, list) or not set(suites) <= SUITES:
        raise ValueError("required-gate receipt has invalid suites")
    check_reused_records(receipt.get("reused", {}), suites, receipt["source_sha"], receipt["event"])
    ci.same_run(client, run)
    return receipt, artifact, archive


def read_gate(client, run):
    """read_receipt, and the receipt's own job results: what a reuse lookup of an earlier run relies on. make merge-pr
    checks the run it merges against GitHub's job record instead (check_pr_run)."""
    receipt, artifact, archive = read_receipt(client, run)
    results, required = receipt.get("results", {}), receipt.get("required_jobs")
    if (not required or any(results.get(job) != "success" for job in required)
            or results.get("plan") != "success"):
        raise ValueError("required-gate receipt has inconsistent job results")
    # Every job this planner requires must have run and passed (checked above for each listed job). A receipt may list more:
    # the merge helper runs from main, so a PR that adds a CI job brings jobs main does not know yet (#2804, batch #2815).
    # Only adding works: a PR that removes or renames a job main requires still fails here until main has the change.
    reused = set(receipt.get("reused", {}))
    if (required != sorted(set(required))
            or not {"process-checks"} | set().union(*(JOBS[name] for name in set(receipt["suites"]) - reused)) <= set(required)):
        raise ValueError("required-gate receipt does not run every suite it did not reuse")
    return receipt, artifact, archive


class GitHubEvidence:
    """Passed ci/required runs read from GitHub; every lookup is pinned to an exact run and attempt, of a PR's merge
    into a commit on base (pr_merge, in root)."""

    def __init__(self, client, root, base):
        self.client, self.root, self.base = client, root, base
        # (commit, run, attempt) -> (run, receipt): a run stands for several suites, each looked up inside one budget.
        self.gates = {}

    def gate(self, sha_value, run_id, attempt):
        """A pull request run of the commit and its verified ci/required receipt, read once."""
        key = (sha_value, run_id, attempt)
        if key not in self.gates:
            run = self.pr_run(sha_value, run_id, attempt)
            self.gates[key] = (run, read_gate(self.client, run)[0])
        return self.gates[key]

    def pr_run(self, sha_value, run_id, attempt):
        run = self.client.api(f"actions/runs/{run_id}")
        ci.check_run(run, self.client.repository, run_id)
        if run.get("event") != "pull_request" or run.get("head_sha") != sha_value:
            raise ValueError("the recorded run belongs to another source or event")
        if run.get("run_attempt") != attempt:
            raise ValueError("the recorded run attempt is no longer its latest attempt")
        # Of any PR: a batch's members ran on their own. Another PR's run may stand for a suite: a workflow change
        # between its head and this one is a shared input, which blocks reuse, and this head can change no workflow
        # (make merge-pr refuses that).
        pr_merge(self.client, self.root, run, self.base)
        return run

    def passed_gate(self, sha_value):
        """The run behind the commit's latest ci/required check, which must be a pass."""
        checks = self.client.pages(f"commits/{sha(sha_value)}/check-runs?check_name=ci%2Frequired&filter=latest", "check_runs")
        checks = [c for c in checks if c.get("name") == "ci/required" and c.get("head_sha") == sha_value
                  and c.get("app", {}).get("slug") == "github-actions" and positive(c.get("id"))]
        if not checks:
            raise ValueError("the passed head has no ci/required check")
        latest = max(checks, key=lambda c: c["id"])
        if latest.get("status") != "completed" or latest.get("conclusion") != "success":
            raise ValueError("the passed head's latest ci/required is not a pass")
        job = self.client.api(f"actions/jobs/{latest['id']}")
        if (job.get("id") != latest["id"] or job.get("name") != "ci/required" or job.get("head_sha") != sha_value
                or job.get("conclusion") != "success" or not positive(job.get("run_id")) or not positive(job.get("run_attempt"))):
            raise ValueError("the ci/required check does not match its job")
        run, receipt = self.gate(sha_value, job["run_id"], job["run_attempt"])
        return dict(run_id=run["id"], run_attempt=run["run_attempt"], url=run["html_url"], receipt=receipt)

    def ran(self, sha_value, run_id, attempt, suite):
        """The tested tree and link of a run that itself ran and passed this suite."""
        run, receipt = self.gate(sha_value, run_id, attempt)
        if suite not in receipt["suites"] or suite in receipt.get("reused", {}):
            raise ValueError("the recorded run did not run this suite")
        return dict(tree=receipt["source_tree"], url=run["html_url"])


def pr_selection(root, base, head):
    """The suites a diff from base to head selects: (changed paths, those it adds or modifies, suites, each path's
    reasons), or ValueError when refused() refuses its paths. make merge-pr calls main's copy for a PR's diff."""
    # Treat renames as deletion + addition so both input boundaries apply.
    paths = changed_paths(root, base, head)
    reason = refused(paths, tree_paths(root, head))
    if reason:
        raise ValueError(reason)
    present = set(changed_paths(root, base, head, present_only=True))
    suites, reasons = select(paths, present)
    every = [path for path in paths if runs_every_suite(path)]
    if every:
        suites = set(SUITES)
        reasons.update({path: sorted(SUITES) for path in every})
    return paths, present, suites, reasons


def make_plan(root, event_name, event, scope="full", source=None, evidence=None, e2e_files=""):
    head = sha(source or git(root, "rev-parse", "HEAD"))
    if git(root, "rev-parse", "HEAD") != head:
        raise ValueError("checkout differs from the requested source")
    base = None
    draft = False
    paths, reasons, present = [], {}, None
    if event_name == "pull_request":
        pr = event["pull_request"]
        draft = pr.get("draft", False)
        if not isinstance(draft, bool):
            raise ValueError("invalid PR draft state")
        if sha(pr["head"]["sha"]) != head:
            raise ValueError("PR head differs from the checkout")
        # Use Git, not the event's truncated paths or GitHub's limited file API.
        base = sha(git(root, "merge-base", sha(pr["base"]["sha"]), head))
    elif event_name == "merge_group":
        group = event["merge_group"]
        if event.get("action") != "checks_requested" or sha(group["head_sha"]) != head:
            raise ValueError("merge group differs from the checkout")
        base = sha(group["base_sha"])
        git(root, "merge-base", "--is-ancestor", base, head)
    elif event_name not in {"workflow_dispatch", "workflow_call"}:
        raise ValueError("unsupported CI event")
    if base:
        paths, present, suites, reasons = pr_selection(root, base, head)
        if event_name == "merge_group":
            suites = set()  # The PR run tested these changes; releases test the rest.
    else:
        if scope not in MANUAL:
            raise ValueError("invalid manual CI scope")
        suites = MANUAL[scope]
    # A run by hand names linux-e2e's files; a pull request's come from its diff.
    files = e2e_files.split()
    if not base and scope == "linux-e2e" and not files:
        raise ValueError("scope linux-e2e runs the cli/e2e files e2e_files names, and it names none")
    if files and (base or scope != "linux-e2e"):
        raise ValueError("e2e_files is only for a run by hand with scope linux-e2e")
    for path in files:
        # -r: a folder named like a file lists what is inside it.
        if not linux_e2e_file(path) or git(root, "ls-tree", "-r", "--name-only", head, "--", path) != path:
            raise ValueError(f"e2e_files: {path!r} is not a cli/e2e file at {head[:12]} that linux-e2e runs")
    reused, reuse = {}, dict(status="none", reason="only a ready PR's update merge can reuse", rerun={})
    if event_name == "pull_request" and not draft and suites:
        reused, reuse = plan_reuse(root, head, base_sha(event), suites, evidence)
    running = suites - set(reused)
    required = {"process-checks"} | set().union(*(JOBS[name] for name in running))
    return dict(schema=1, kind="ci-plan", event=event_name, head=head, base=base, draft=draft,
                tree=git(root, "rev-parse", "HEAD^{tree}"), paths=paths, reasons=reasons,
                suites=sorted(suites), required_jobs=sorted(required), reused=reused, reuse=reuse,
                e2e=e2e_plan(paths, running, root, head, present, files or None),
                local_checks=local_checks.required_checks(paths) if event_name == "pull_request" else [],
                manual_acceptance="Review still selects relevant native, real-engine, hardware and visual acceptance.")


def e2e_plan(paths, running, root=None, head=None, present=None, files=None):
    """What the running end-to-end suites' jobs read besides their flags: whether windows-e2e adds arm64 (for a
    Windows-only path, or a run by hand, which names none), the Device packages to build, and linux-e2e's files
    (cli/-relative; a run by hand's files, else the present paths', the Orca files, hookWait's, the dial app eval's, the
    dial's cards', their Needs you rows', their counts', the Stop look's and the hardware watch's for what they cover,
    and the canary for what it runs for, or when a change that runs every suite runs it with none of its own files) and
    rows, or the full suite above LINUX_E2E_FILES_MAX files, its files still listed."""
    arm64 = "windows-e2e" in running and (not paths or any(windows_only(path) for path in paths))
    builds = [dict(bundle=bundle, arch=arch) for bundle, arch in DEVICE_APP_PACKAGES
              if any((bundle, arch) in DEVICE_APP_BUILDS.get(suite, ()) for suite in running)]
    linux = dict(linux_files=[], linux_shards=0, linux_full=False)
    if "linux-e2e" in running:
        if files is None:
            files = [path for path in paths if (present is None or path in present) and linux_e2e_file(path)]
            for covered, listed_files, name in ((linux_e2e_orca_path, LINUX_E2E_ORCA_FILES, "LINUX_E2E_ORCA_FILES"),
                                                (linux_e2e_hook_wait_path, LINUX_E2E_HOOK_WAIT_FILES,
                                                 "LINUX_E2E_HOOK_WAIT_FILES"),
                                                (linux_e2e_app_eval_path, LINUX_E2E_APP_EVAL_FILES,
                                                 "LINUX_E2E_APP_EVAL_FILES"),
                                                (linux_e2e_dial_card_path, LINUX_E2E_DIAL_CARD_FILES,
                                                 "LINUX_E2E_DIAL_CARD_FILES"),
                                                (linux_e2e_dial_needs_path, LINUX_E2E_DIAL_NEEDS_FILES,
                                                 "LINUX_E2E_DIAL_NEEDS_FILES"),
                                                (linux_e2e_dial_usage_path, LINUX_E2E_DIAL_USAGE_FILES,
                                                 "LINUX_E2E_DIAL_USAGE_FILES"),
                                                (linux_e2e_dial_stop_look_path, LINUX_E2E_DIAL_STOP_LOOK_FILES,
                                                 "LINUX_E2E_DIAL_STOP_LOOK_FILES"),
                                                (linux_e2e_hardware_watch_path, LINUX_E2E_HARDWARE_WATCH_FILES,
                                                 "LINUX_E2E_HARDWARE_WATCH_FILES")):
                if not any(covered(path) for path in paths):
                    continue
                at_head = git(root, "ls-tree", "-r", "--name-only", head, "--", *listed_files).splitlines()
                missing = [path for path in listed_files if path not in at_head]
                if missing:
                    raise ValueError(f"linux-e2e: {', '.join(missing)} not at {head[:12]}; update "
                                     f"{name} in scripts/ci-plan.py")
                files += listed_files
            if not files or any(linux_e2e_canary_path(path) for path in paths):
                if git(root, "ls-tree", "-r", "--name-only", head, "--", LINUX_E2E_CANARY) != LINUX_E2E_CANARY:
                    raise ValueError(f"linux-e2e: its canary {LINUX_E2E_CANARY} is not at {head[:12]}; name another "
                                     "real-backend e2e file as LINUX_E2E_CANARY in scripts/ci-plan.py")
                files.append(LINUX_E2E_CANARY)
        for path in files:
            if not E2E_FILE.fullmatch(path):
                raise ValueError(f"linux-e2e: {shown(path)} is not a plain file name; name e2e files with letters, "
                                 "digits, '_', '-' and '.'")
        files = sorted({path.removeprefix("cli/") for path in files})
        # The full suite keeps its files: make merge-pr holds the run to them (outputs() passes none to Vitest).
        full = len(files) > LINUX_E2E_FILES_MAX
        linux.update(linux_files=files, linux_full=full,
                     linux_shards=LINUX_E2E_FULL_SHARDS if full else linux_e2e_shards(root, head, files))
    return dict(windows_arm64=arm64, device_app_builds=builds, **linux)


def linux_e2e_shards(root, head, files):
    """One runner per LINUX_E2E_RUNNER_MS of the files' hinted time (the head's cli/ci-e2e-durations.json, as the nightly
    shards are split), at least one, and at most one per file and LINUX_E2E_RUNNERS."""
    try:
        hints = json.loads(git(root, "show", f"{head}:cli/ci-e2e-durations.json"))
        total = sum(float(hints["durationMs"].get(file, hints["defaultDurationMs"])) for file in files)
        runners = math.ceil(total / LINUX_E2E_RUNNER_MS)
    except (subprocess.CalledProcessError, ValueError, KeyError, TypeError, AttributeError, OverflowError) as error:
        raise ValueError(f"linux-e2e: cli/ci-e2e-durations.json at {head} gives no timing hints "
                         f"({type(error).__name__})") from None
    return min(LINUX_E2E_RUNNERS, len(files), max(1, runners))


def outputs(record):
    """The plan job's outputs (ci.yml): whether it is ready, each suite's flag, and the end-to-end inputs. Never the
    plan, whose paths have no bound: the jobs read it from its ci-plan artifact, as a step's env (and ci/required's
    toJSON(needs)) Linux limits to 128 KiB a string."""
    values = dict(ready="false" if record["draft"] else "true")
    # A reused suite's jobs skip; ci/required accepts that skip only for it.
    for suite in sorted(SUITES):
        values[suite] = "true" if suite in record["suites"] and suite not in record["reused"] else "false"
    e2e = record["e2e"]
    values["windows-e2e-arm64"] = "true" if e2e["windows_arm64"] else "false"
    values["device-app-builds"] = json.dumps(e2e["device_app_builds"], separators=(",", ":"))
    # The full suite runs every file the CI config includes: Vitest gets no list.
    values["linux-e2e-files"] = "" if e2e["linux_full"] else " ".join(e2e["linux_files"])
    values["linux-e2e-shards"] = json.dumps(list(range(1, e2e["linux_shards"] + 1)), separators=(",", ":"))
    values["linux-e2e-full"] = "true" if e2e["linux_full"] else "false"
    # The canary runs on the real backend: in the run, it must pass a case, never skip as without that backend.
    canary = LINUX_E2E_CANARY.removeprefix("cli/")
    values["linux-e2e-must-pass"] = canary if e2e["linux_full"] or canary in e2e["linux_files"] else ""
    return values


def base_sha(event):
    return sha(event["pull_request"]["base"]["sha"])


def verify(plan, needs, source):
    if plan.get("schema") != 1 or plan.get("kind") != "ci-plan" or plan.get("head") != sha(source):
        raise ValueError("CI plan identity does not match this source")
    sha(plan.get("tree"))
    if plan.get("draft") is not False:
        raise ValueError("Draft PR: complete component validation is deferred until ready_for_review")
    suites = plan.get("suites")
    if not isinstance(suites, list) or len(set(suites)) != len(suites) or not set(suites) <= SUITES:
        raise ValueError("invalid planned suites")
    reused = check_reused_records(plan.get("reused", {}), suites, plan["head"], plan.get("event"))
    expected = {"process-checks"} | set().union(*(JOBS[name] for name in set(suites) - set(reused)))
    if plan.get("required_jobs") != sorted(expected):
        raise ValueError("CI plan has incomplete job coverage")
    if needs.get("plan", {}).get("result") != "success":
        raise ValueError("CI planning did not pass")
    for job in expected:
        if needs.get(job, {}).get("result") != "success":
            raise ValueError(f"required CI job did not pass: {job}")
    for job in set().union(*(JOBS[name] for name in reused)):
        if needs.get(job, {}).get("result") != "skipped":
            raise ValueError(f"reused CI job ran again: {job}")
    for job, result in needs.items():
        if result.get("result") not in {"success", "skipped"}:
            raise ValueError(f"CI job did not complete successfully: {job}")
    required = local_checks.planned_checks(plan)
    try:
        receipts = json.loads(needs.get("process-checks", {}).get("outputs", {}).get("local_receipts", "[]"))
    except (ValueError, TypeError):
        receipts = None  # No receipt: validate_receipts names what is missing.
    receipts = local_checks.validate_receipts(plan["head"], required, receipts)
    return dict(schema=1, kind="ci-required", status="passed", source_sha=plan["head"],
                source_tree=plan["tree"], event=plan["event"], base=plan["base"],
                suites=suites, required_jobs=sorted(expected), results={k: v["result"] for k, v in needs.items()},
                reused=reused, reuse=plan.get("reuse"),
                local_receipts=receipts,
                run_id=int(os.environ.get("GITHUB_RUN_ID", "0")), run_attempt=int(os.environ.get("GITHUB_RUN_ATTEMPT", "0")))


RUN_URL = re.compile(r"https://github\.com/[A-Za-z0-9][A-Za-z0-9_.-]*/[A-Za-z0-9][A-Za-z0-9_.-]*/actions/runs/[1-9][0-9]*")


def is_sha(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{40}", value) is not None


def positive(value):
    return type(value) is int and value > 0


def check_reused_records(reused, suites, head, event):
    """The shape of a plan's or receipt's reused results; the merge helper re-derives their substance."""
    if not isinstance(reused, dict) or not set(reused) <= set(suites):
        raise ValueError("reused suites must be planned suites")
    if reused and event != "pull_request":
        raise ValueError("only a pull request's update merge can reuse results")
    for suite, record in reused.items():
        if (not isinstance(record, dict) or not is_sha(record.get("origin_sha")) or record["origin_sha"] == head
                or not is_sha(record.get("origin_tree"))
                or not positive(record.get("run_id")) or not positive(record.get("run_attempt"))
                or not isinstance(record.get("run_url"), str) or not RUN_URL.fullmatch(record["run_url"])
                or not record["run_url"].endswith(f"/actions/runs/{record['run_id']}")
                or not isinstance(record.get("reason"), str)):
            raise ValueError(f"malformed reused result: {suite}")
    return reused


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--scope", default="full")
    parser.add_argument("--e2e-files", default="", help="with scope linux-e2e: the cli/e2e files to run, separated by spaces")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.verify:
        plan = json.loads(Path(os.environ["CI_PLAN_PATH"]).read_text())
        if (git(Path.cwd(), "rev-parse", "HEAD") != os.environ["CI_SOURCE_SHA"]
                or git(Path.cwd(), "rev-parse", "HEAD^{tree}") != plan.get("tree")):
            raise ValueError("CI gate checkout differs from the planned source")
        record = verify(plan, json.loads(os.environ["CI_NEEDS"]), os.environ["CI_SOURCE_SHA"])
    else:
        event_name = os.environ["GITHUB_EVENT_NAME"]
        event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
        # Read-only Actions lookups with a one-minute budget, of runs into the PR's base, whose history the checkout
        # holds; any failure reruns as before.
        evidence = (GitHubEvidence(ci.Client(os.environ["GITHUB_REPOSITORY"], time.monotonic() + REUSE_LOOKUP_SECONDS),
                                   Path.cwd(), base_sha(event))
                    if event_name == "pull_request" and os.environ.get("GH_TOKEN") else None)
        record = make_plan(Path.cwd(), event_name, event, args.scope, os.environ["CI_SOURCE_SHA"], evidence,
                           args.e2e_files)
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            output.writelines(f"{name}={value}\n" for name, value in outputs(record).items())
    args.output.write_text(json.dumps(record, indent=2) + "\n")
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
        summary.write(f"Source: `{record.get('head', record.get('source_sha'))}`\n\n")
        summary.write("Automatic suites: " + ", ".join(record["suites"] or ["repository process checks"]) + ".\n")
        if record.get("local_checks"):
            summary.write("\nRequired local receipts: " + ", ".join(record["local_checks"]) + ".\n")
        for suite, reused in sorted((record.get("reused") or {}).items()):
            summary.write(f"\nReused `{suite}` from [run {reused['run_id']}]({reused['run_url']}) "
                          f"(attempt {reused['run_attempt']}, `{reused['origin_sha']}`): {reused['reason']}.\n")
        if (record.get("reuse") or {}).get("reason"):
            summary.write(f"\nReuse: {record['reuse']['reason']}.\n")
        for suite, reason in sorted(((record.get("reuse") or {}).get("rerun") or {}).items()):
            summary.write(f"- `{suite}` runs again: {reason}.\n")
        e2e = record.get("e2e")  # A plan's; the gate's receipt has none.
        if e2e and "windows-e2e" in set(record["suites"]) - set(record["reused"]):
            first = next((path for path in record["paths"] if windows_only(path)), None)
            summary.write("\nWindows end to end: " + (
                "x64 alone.\n" if not e2e["windows_arm64"] else "x64 and arm64, run by hand.\n" if first is None else
                # The PR names its paths, and git allows backticks and newlines in one.
                f"x64 and arm64, for the Windows-only `{first}`.\n" if PLAIN_PATH.fullmatch(first) else
                "x64 and arm64, for a Windows-only file.\n"))
        if e2e and e2e["device_app_builds"]:
            summary.write("\nHarness Device builds: "
                          + ", ".join(f"{build['bundle']} {build['arch']}" for build in e2e["device_app_builds"]) + ".\n")
        if e2e and e2e["linux_full"]:
            summary.write(f"\nLinux end to end: more than {LINUX_E2E_FILES_MAX} e2e files, so the full suite on "
                          f"{LINUX_E2E_FULL_SHARDS} shards.\n")
        elif e2e and e2e["linux_files"]:
            files, runners = len(e2e["linux_files"]), e2e["linux_shards"]
            summary.write(f"\nLinux end to end: {files} file{'' if files == 1 else 's'} on {runners} "
                          f"runner{'' if runners == 1 else 's'}: " + ", ".join(f"`{name}`" for name in e2e["linux_files"])
                          + ".\n")
        if record.get("draft"):
            summary.write("Draft PR: only workflow/process checks run; mark ready for review to run the complete affected suites. The integration gate remains blocked.\n")
        summary.write("Native, real-engine, hardware and visual acceptance remain explicit review requirements.\n")
    print(json.dumps(record, indent=2))


if __name__ == "__main__":
    main()
