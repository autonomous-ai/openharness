#!/usr/bin/env python3
"""Compare a Windows run of the desktop suite with the failures recorded for it.

The whole desktop suite runs on Windows (.github/workflows/windows-desktop.yml; spec
docs/superpowers/specs/2026-10-18-windows-desktop-design.md, section 4.1). A test that assumes
POSIX (a /bin/sh fixture, a /Users/me path, file modes) fails there, and is recorded in
test/windows_known_failures.txt as `<file>::<test name>`. `check` fails on any other failure, on
any failure in MUST_PASS (the files that test the Windows branches), and on a run that did not
finish. A recorded test that passes now is named, so the list only shrinks.

`run` runs the suite and then checks it. The suite's own output, some 15,000 lines, goes to a file; the job's log
gets a line a minute, the failing tests and the counts, so that a red run can be read (#6304).

  python tool/windows_test_baseline.py run --results run.json --output run.txt -- flutter test --file-reporter json:run.json
  python tool/windows_test_baseline.py check --results run.json --baseline test/windows_known_failures.txt
  python tool/windows_test_baseline.py write --results x64.json --results arm64.json > test/windows_known_failures.txt
  python tool/windows_test_baseline.py show --results run.json --file test/hidden_process_test.dart
"""
import argparse
import functools
import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

# Every test in these files must pass on Windows: they test the Windows branches themselves, so `write`
# refuses to record them and `check` fails on them. The whole plan's Windows test files are listed here from the
# start (a file that does not exist yet is simply never seen), so no later task's test can enter the baseline.
MUST_PASS = frozenset({
    # C1
    "test/home_dir_test.dart",
    "test/folder_commands_test.dart",
    "test/harness_cli_runner_windows_test.dart",
    "test/environment_provisioner_windows_test.dart",
    "test/hidden_process_test.dart",
    "test/viewer_mode_test.dart",
    "test/windows_boot_test.dart",
    # C2
    "test/windows_pipe_auth_test.dart",
    "test/daemon_pipe_record_test.dart",
    "test/windows_pipe_test.dart",
    "test/trusted_pipe_test.dart",
    "test/daemon_tcp_port_test.dart",
    "test/daemon_trusted_pipe_test.dart",
    # C3
    "test/windows_runner_contract_test.dart",
    "test/notification_link_test.dart",
    "test/windows_system_notifier_test.dart",
    "test/windows_clipboard_fonts_test.dart",
    "test/windows_shortcuts_test.dart",
    # C4
    "test/started_marker_test.dart",
    "test/windows_update_swap_test.dart",
    "test/windows_self_install_test.dart",
    "test/windows_self_install_boot_test.dart",
    # The test process itself (#6304)
    "test/windows_test_stack_test.dart",
})

HEADER = """\
# Desktop tests that fail on Windows because they assume POSIX, one `<file>::<test name>` per line.
# Written by `python tool/windows_test_baseline.py write` from a Windows desktop workflow run, then
# reviewed: an entry belongs here only when its test exercises macOS or Linux behaviour. A failure
# in a Windows branch is fixed, never recorded. Remove an entry once its test passes on Windows.
"""


def suite_file(path):
    """`test/x_test.dart` for a suite's absolute path, with forward slashes."""
    text = path.replace("\\", "/")
    at = text.rfind("/test/")
    return text[at + 1:] if at >= 0 else text


def events_of(path):
    events, passed = [], {}
    # Not splitlines(): a name may hold U+2028, U+2029 or U+0085, which JSON leaves as they are.
    for line in Path(path).read_text(encoding="utf-8", errors="replace").split("\n"):
        try:
            event = json.loads(line)
        except ValueError:
            continue  # Flutter also prints build output that is not JSON.
        if not isinstance(event, dict):
            continue
        events.append(event)
        if event.get("type") == "testDone" and event.get("result") == "success":
            passed[event.get("testID")] = event
        elif event.get("type") == "error" and event.get("testID") in passed:
            # Thrown after the test was done: it failed, passed or skipped as it was written down before.
            passed[event["testID"]].update(result="error", skipped=False)
    return events


def outcomes(paths):
    """Outcomes and whether every log ended normally with all started tests finished."""
    found, complete = [], True
    for path in paths:
        suites, tests, pending, done, interrupted = {}, {}, set(), False, False
        for event in events_of(path):
            kind = event.get("type")
            if kind == "suite":
                suites[event["suite"]["id"]] = suite_file(event["suite"].get("path") or "")
            elif kind == "testStart":
                tests[event["test"]["id"]] = event["test"]
                pending.add(event["test"]["id"])
            elif kind == "testDone":
                pending.discard(event.get("testID"))
                test = tests.get(event.get("testID"))
                if test is None:
                    continue
                name = test.get("name", "")
                if name.startswith("loading "):
                    name = "(loading)"
                key = f"{suites.get(test.get('suiteID'), '?')}::{name}"
                found.append((key, event.get("result"), bool(event.get("skipped")), bool(event.get("hidden"))))
            elif kind == "done":
                # test_core emits success:null when its engine closes early.
                # A normal completed failure is success:false and stays valid.
                if isinstance(event.get("success"), bool):
                    done = True
                else:
                    interrupted = True
        complete = complete and done and not interrupted and not pending
    return found, complete


def read_runs(paths):
    """(failed, passed, complete): a test that failed on any run is failed."""
    failed, passed = set(), set()
    found, complete = outcomes(paths)
    for key, result, skipped, hidden in found:
        if skipped:
            continue
        if result == "success":
            if not hidden:
                passed.add(key)
        else:
            failed.add(key)  # a hidden entry that failed is a file that did not load
    return failed, passed - failed, complete


def read_baseline(path):
    entries = set()
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            entries.add(line)
    return entries


def must_pass(entries):
    return sorted(e for e in entries if e.split("::", 1)[0] in MUST_PASS)


def check(results, baseline_file, out=print):
    failed, passed, complete = read_runs(results)
    recorded = read_baseline(baseline_file)
    problems = []
    if not complete:
        problems.append("a run did not finish (missing/invalid 'done' status or tests without outcomes): it crashed or was cut short")
    required = must_pass(failed)
    problems += [f"must pass on Windows: {e}" for e in required]
    problems += [f"new failure: {e}" for e in sorted(failed - recorded) if e not in required]
    for entry in sorted(recorded & passed):
        out(f"::warning::passes on Windows now; remove it from {baseline_file}: {entry}")
    out(f"{len(failed)} failing, {len(failed & recorded)} of them recorded in {baseline_file}")
    for problem in problems:
        out(f"::error::{problem}")
    return 1 if problems else 0


def write(results, out=print):
    failed, _, complete = read_runs(results)
    if not complete:
        print("error: a run did not finish; record a baseline from a complete run", file=sys.stderr)
        return 1
    required = must_pass(failed)
    for entry in required:
        print(f"error: must pass on Windows, fix it instead: {entry}", file=sys.stderr)
    if required:
        return 1
    out(HEADER.rstrip("\n"))
    for entry in sorted(failed):
        out(entry)
    return 0


def show(results, file, out=print):
    """Each test of one file and how it ended, skips included: proof a Windows-only group ran."""
    found, _ = outcomes(results)
    for key, result, skipped, hidden in found:
        if key.split("::", 1)[0] == file and not hidden:
            out(f"{'skipped' if skipped else result} {key}")
    return 0


# What `run` shows: a line of a test's text, the lines of one test, the lines of all; a line of `check`, its lines.
TEXT_WIDTH, TEXT_LINES, ALL_LINES, CHECK_WIDTH, CHECK_LINES = 300, 40, 1500, 1000, 200
# A test whose process went away: the suite writes no error for it, and its own output shows it as passed.
NO_TEXT = "no error was written: the test's process ended first"


def plain(text, width=TEXT_WIDTH):
    """Outside text as the job's log can show it: a runner takes `##[` anywhere in a line as a command."""
    return re.sub(r"[\x00-\x1f\x7f]", " ", text).replace("##[", "# #[")[:width]


class Progress:
    """How many test files are done, from a results file that is still being written."""

    def __init__(self, results):
        self.path, self.at, self.rest = Path(results), 0, b""
        self.suites, self.tests, self.open, self.ended = {}, {}, {}, set()

    def files_done(self):
        if self.path.exists():
            with self.path.open("rb") as file:
                file.seek(self.at)
                new = file.read()
            self.at += len(new)
            *lines, self.rest = (self.rest + new).split(b"\n")
            for line in lines:
                try:
                    self._take(json.loads(line))
                except (ValueError, KeyError, TypeError):
                    continue  # Not an event of the suite's.
        return len(self.ended - {file for file, tests in self.open.items() if tests})

    def _take(self, event):
        kind = event["type"]
        if kind == "suite":
            self.suites[event["suite"]["id"]] = event["suite"].get("path")
        elif kind == "testStart":
            file = self.suites.get(event["test"]["suiteID"])
            self.tests[event["test"]["id"]] = file
            self.open.setdefault(file, set()).add(event["test"]["id"])
        elif kind == "testDone":
            file = self.tests[event["testID"]]
            self.open[file].discard(event["testID"])
            if not event.get("hidden"):
                self.ended.add(file)


def failure_texts(results):
    """[(test, lines)] of every failing test, with what it said."""
    suites, tests, said, failing = {}, {}, {}, []
    for event in events_of(results):
        kind = event.get("type")
        if kind == "suite":
            suites[event["suite"]["id"]] = suite_file(event["suite"].get("path") or "")
        elif kind == "testStart":
            tests[event["test"]["id"]] = event["test"]
        elif kind == "error":
            said.setdefault(event.get("testID"), []).extend(
                f"{event.get('error') or ''}\n{event.get('stackTrace') or ''}".splitlines())
        elif kind == "testDone" and event.get("result") != "success" and event.get("testID") in tests:
            test = tests[event["testID"]]
            name = "(loading)" if test.get("name", "").startswith("loading ") else test.get("name", "")
            failing.append((f"{suites.get(test.get('suiteID'), '?')}::{name}", event["testID"]))
    return [(key, [line for line in said.get(test, []) if line.strip()] or [NO_TEXT]) for key, test in failing]


def show_failures(results, recorded, out):
    """The failing tests with their text, the new ones first, cut to what a log can hold."""
    left = ALL_LINES
    failing = sorted(failure_texts(results), key=lambda item: item[0] in recorded)
    for index, (key, lines) in enumerate(failing):
        if left <= 0:
            out(f"... and {len(failing) - index} more failing tests, in the uploaded files")
            return
        out(f"{'known failure' if key in recorded else 'NEW FAILURE'}: {plain(key)}")
        for line in lines[:TEXT_LINES]:
            out(f"  | {plain(line)}")
        if len(lines) > TEXT_LINES:
            out(f"  | ... {len(lines) - TEXT_LINES} more lines, in the uploaded files")
        left -= 2 + min(len(lines), TEXT_LINES)


def run(command, results, output, baseline_file, out=print, every=60):
    """Run the suite with its output in a file, say once a minute how far it is, then check it.

    Red whenever the suite ended badly, and whenever `check` is: a suite with recorded failures ends with 1."""
    Path(results).unlink(missing_ok=True)
    progress, began = Progress(results), time.monotonic()
    with open(output, "wb") as file:
        suite = subprocess.Popen([shutil.which(command[0]) or command[0], *command[1:]],
                                 stdin=subprocess.DEVNULL, stdout=file, stderr=subprocess.STDOUT)
        while True:
            try:
                code = suite.wait(timeout=every)
                break
            except subprocess.TimeoutExpired:
                try:
                    done = progress.files_done()
                except (OSError, RecursionError):
                    continue  # Only the progress is lost, never the run.
                out(f"{int((time.monotonic() - began) / 60)} min: {done} files done")
    if not Path(results).exists():
        out(f"::error::the suite ended with {code} and left no results")
        return code or 1
    show_failures(results, read_baseline(baseline_file), out)
    checked = []
    red = check([results], baseline_file, out=checked.append)
    for line in checked[:CHECK_LINES]:
        out(plain(line, CHECK_WIDTH))
    if len(checked) > CHECK_LINES:
        out(f"... and {len(checked) - CHECK_LINES} more lines")
    found, _ = outcomes([results])
    failed = sum(result != "success" for _, result, _, _ in found)
    shown = [skipped for _, result, skipped, hidden in found if result == "success" and not hidden]
    files = {key.split("::", 1)[0] for key, _, _, _ in found}
    out(f"{len(files)} files: {shown.count(False)} passed, {failed} failed, {shown.count(True)} skipped")
    if code not in (0, 1) or (code and not failed):
        out(f"::error::the suite ended with {code}, which its failing tests don't explain")
        return code
    return code or 1 if red else 0


def main(argv=None):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("mode", choices=["run", "check", "write", "show"])
    parser.add_argument("--results", action="append", required=True, help="a flutter test JSON log; repeat for several")
    parser.add_argument("--baseline", default="test/windows_known_failures.txt")
    parser.add_argument("--file", help="show: the test file, as test/x_test.dart")
    parser.add_argument("--output", help="run: the file for the suite's own output")
    parser.add_argument("command", nargs="*", help="run: the suite's command, after --")
    args = parser.parse_args(argv)
    if args.mode == "run":
        if not args.output or not args.command:
            parser.error("run needs --output and a command after --")
        return run(args.command, args.results[0], args.output, args.baseline, out=functools.partial(print, flush=True))
    if args.mode == "check":
        return check(args.results, args.baseline)
    if args.mode == "write":
        return write(args.results)
    return show(args.results, args.file)


if __name__ == "__main__":
    sys.exit(main())
