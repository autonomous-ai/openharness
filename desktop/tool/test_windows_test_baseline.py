#!/usr/bin/env python3
"""Tests for windows_test_baseline.py. Run: python3 desktop/tool/test_windows_test_baseline.py"""
import contextlib
import io
import json
import sys
import tempfile
import unittest
import unittest.mock
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import windows_test_baseline as baseline  # noqa: E402


def run_log(directory, tests, done=True):
    """A `flutter test --file-reporter json:...` log. tests: (file, name, result), where result is
    success, failure, error or skipped."""
    events, suites = [], {}
    for index, (file, name, result) in enumerate(tests):
        if file not in suites:
            suites[file] = len(suites)
            windows_path = "D:\\a\\repo\\desktop\\" + file.replace("/", "\\")
            events.append({"type": "suite", "suite": {"id": suites[file], "platform": "vm", "path": windows_path}})
        events.append({"type": "testStart", "test": {"id": index, "name": name, "suiteID": suites[file]}})
        events.append({
            "type": "testDone",
            "testID": index,
            "result": "success" if result == "skipped" else result,
            "skipped": result == "skipped",
            "hidden": name.startswith("loading "),
        })
    if done:
        events.append({"type": "done", "success": False})
    path = Path(directory) / f"run-{len(list(Path(directory).iterdir()))}.json"
    path.write_text("Building flutter tool...\n" + "\n".join(json.dumps(e, ensure_ascii=False) for e in events) + "\n", encoding="utf-8")
    return str(path)


class BaselineTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.baseline = Path(self.dir.name) / "known.txt"
        self.baseline.write_text(baseline.HEADER + "test/posix_test.dart::uses /bin/sh\n", encoding="utf-8")

    def check(self, *logs):
        lines = []
        code = baseline.check(list(logs), str(self.baseline), out=lines.append)
        return code, "\n".join(lines)

    def test_a_recorded_failure_passes_and_a_new_one_fails(self):
        recorded = run_log(self.dir.name, [("test/posix_test.dart", "uses /bin/sh", "failure"), ("test/a_test.dart", "works", "success")])
        self.assertEqual(self.check(recorded)[0], 0)
        new = run_log(self.dir.name, [("test/posix_test.dart", "uses /bin/sh", "failure"), ("test/a_test.dart", "works", "error")])
        code, out = self.check(new)
        self.assertEqual(code, 1)
        self.assertIn("new failure: test/a_test.dart::works", out)

    def test_a_must_pass_file_fails_even_when_recorded(self):
        entry = "test/home_dir_test.dart::homeDir is USERPROFILE on Windows"
        self.baseline.write_text(baseline.HEADER + entry + "\n", encoding="utf-8")
        log = run_log(self.dir.name, [("test/home_dir_test.dart", "homeDir is USERPROFILE on Windows", "failure")])
        code, out = self.check(log)
        self.assertEqual(code, 1)
        self.assertIn("must pass on Windows: " + entry, out)

    def test_a_file_that_does_not_load_is_a_failure(self):
        log = run_log(self.dir.name, [("test/b_test.dart", "loading D:\\a\\repo\\desktop\\test\\b_test.dart", "error")])
        code, out = self.check(log)
        self.assertEqual(code, 1)
        self.assertIn("new failure: test/b_test.dart::(loading)", out)

    def test_a_run_that_did_not_finish_fails(self):
        log = run_log(self.dir.name, [("test/a_test.dart", "works", "success")], done=False)
        code, out = self.check(log)
        self.assertEqual(code, 1)
        self.assertIn("did not finish", out)

    def test_premature_reporter_done_status_fails_check_and_write(self):
        for done in [{"type": "done", "success": None}, {"type": "done"}]:
            with self.subTest(done=done):
                log = run_log(self.dir.name, [("test/posix_test.dart", "uses /bin/sh", "failure")])
                lines = Path(log).read_text(encoding="utf-8").splitlines()
                lines[-1] = json.dumps(done)
                Path(log).write_text("\n".join(lines) + "\n", encoding="utf-8")
                code, out = self.check(log)
                self.assertEqual(code, 1)
                self.assertIn("did not finish", out)
                with contextlib.redirect_stderr(io.StringIO()):
                    self.assertEqual(baseline.write([log], out=lambda _: None), 1)

    def test_started_tests_without_outcomes_fail_even_with_successful_done(self):
        for file in ["test/home_dir_test.dart", "test/shared_test.dart"]:
            with self.subTest(file=file):
                log = run_log(self.dir.name, [(file, "unfinished", "success")])
                lines = [line for line in Path(log).read_text(encoding="utf-8").splitlines()
                         if '"type": "testDone"' not in line]
                lines[-1] = json.dumps({"type": "done", "success": True})
                Path(log).write_text("\n".join(lines) + "\n", encoding="utf-8")
                code, out = self.check(log)
                self.assertEqual(code, 1)
                self.assertIn("did not finish", out)
                with contextlib.redirect_stderr(io.StringIO()):
                    self.assertEqual(baseline.write([log], out=lambda _: None), 1)

    def test_completed_successful_and_recorded_failed_runs_remain_complete(self):
        failed = run_log(self.dir.name, [("test/posix_test.dart", "uses /bin/sh", "failure")])
        self.assertEqual(self.check(failed)[0], 0)
        self.assertEqual(baseline.write([failed], out=lambda _: None), 0)
        passed = run_log(self.dir.name, [("test/shared_test.dart", "finished", "success")])
        lines = Path(passed).read_text(encoding="utf-8").splitlines()
        lines[-1] = json.dumps({"type": "done", "success": True})
        Path(passed).write_text("\n".join(lines) + "\n", encoding="utf-8")
        self.assertEqual(self.check(passed)[0], 0)
        self.assertEqual(baseline.write([passed], out=lambda _: None), 0)

    def test_skips_are_not_failures_and_a_fixed_test_is_named(self):
        log = run_log(self.dir.name, [("test/posix_test.dart", "uses /bin/sh", "success"), ("test/w_test.dart", "on Windows", "skipped")])
        code, out = self.check(log)
        self.assertEqual(code, 0)
        self.assertIn("passes on Windows now", out)

    def test_two_architectures_fail_a_test_that_fails_on_either(self):
        x64 = run_log(self.dir.name, [("test/a_test.dart", "works", "success")])
        arm64 = run_log(self.dir.name, [("test/a_test.dart", "works", "failure")])
        self.assertEqual(self.check(x64, arm64)[0], 1)

    def test_write_records_failures_but_refuses_a_must_pass_one(self):
        lines = []
        log = run_log(self.dir.name, [("test/posix_test.dart", "uses /bin/sh", "failure")])
        self.assertEqual(baseline.write([log], out=lines.append), 0)
        self.assertEqual(lines[-1], "test/posix_test.dart::uses /bin/sh")
        must = run_log(self.dir.name, [("test/viewer_mode_test.dart", "x", "failure")])
        self.assertEqual(baseline.write([must], out=lambda _: None), 1)

    def test_show_lists_one_file_with_skips(self):
        lines = []
        log = run_log(self.dir.name, [("test/w_test.dart", "on Windows a", "skipped"), ("test/w_test.dart", "b", "success")])
        baseline.show([log], "test/w_test.dart", out=lines.append)
        self.assertEqual(lines, ["skipped test/w_test.dart::on Windows a", "success test/w_test.dart::b"])


# A stand-in for `flutter test`: writes the log it is given, prints a lot, ends with a code.
SUITE = """
import shutil, sys, time
log, results, lines, code, wait = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), float(sys.argv[5])
for line in range(lines): print("ok", line)
if log != "-": shutil.copyfile(log, results)
sys.stdout.flush(); time.sleep(wait); print("the suite's last line", file=sys.stderr)
sys.exit(code)
"""


class RunTest(unittest.TestCase):
    """`run`: the suite's own output goes to a file, never to the job's log (#6304)."""

    setUp = BaselineTest.setUp

    def suite(self, tests, code=1, lines=0, wait=0, done=True, every=60, output=None, texts=None):
        source = Path(self.dir.name) / "source"
        source.mkdir(exist_ok=True)
        log = run_log(source, tests, done) if tests is not None else "-"
        for index, text in (texts or {}).items():
            with open(log, "a", encoding="utf-8") as file:
                file.write(json.dumps({"type": "error", "testID": index, "error": text, "stackTrace": "at a.dart:1"}) + "\n")
        self.output = Path(output or Path(self.dir.name) / "suite.txt")
        results = str(Path(self.dir.name) / "results.json")
        said = []
        command = [sys.executable, "-c", SUITE, log, results, str(lines), str(code), str(wait)]
        ended = baseline.run(command, results, str(self.output), str(self.baseline), out=said.append, every=every)
        return ended, said

    KNOWN = ("test/posix_test.dart", "uses /bin/sh", "failure")

    def test_the_output_goes_to_the_file_whole_and_not_to_the_log(self):
        code, said = self.suite([self.KNOWN, ("test/a_test.dart", "works", "success")], lines=15000)
        self.assertEqual(code, 0)
        self.assertLess(len(said), 20)
        written = self.output.read_text(encoding="utf-8")
        self.assertEqual(written.count("ok "), 15000)
        self.assertIn("the suite's last line", written)

    def test_the_counts_come_at_the_end(self):
        _, said = self.suite([self.KNOWN, ("test/a_test.dart", "works", "success"), ("test/a_test.dart", "later", "skipped")])
        self.assertIn("2 files: 1 passed, 1 failed, 1 skipped", "\n".join(said))

    def test_a_new_failure_is_red_and_its_text_is_shown_before_a_known_one(self):
        code, said = self.suite([self.KNOWN, ("test/a_test.dart", "works", "error")], texts={0: "no sh here", 1: "Expected: 1\nActual: 2"})
        text = "\n".join(said)
        self.assertEqual(code, 1)
        self.assertIn("new failure: test/a_test.dart::works", text)
        self.assertLess(text.index("Actual: 2"), text.index("no sh here"))

    def test_a_failure_without_a_text_says_that_its_process_ended(self):
        # The suite writes no error for a test whose process went away, and its own output shows it as passed.
        code, said = self.suite([self.KNOWN, ("test/a_test.dart", "works", "error")], texts={0: "no sh here"})
        self.assertEqual(code, 1)
        self.assertEqual("\n".join(said).count(baseline.NO_TEXT), 1)
        self.assertIn(baseline.NO_TEXT, said[said.index("NEW FAILURE: test/a_test.dart::works") + 1])

    def test_a_long_failure_is_cut_and_never_a_command_to_the_runner(self):
        failure = "\n".join(["::set-output name=a::b", "##[error]x", "y" * 5000] + ["more"] * 5000)
        code, said = self.suite([("test/a_test.dart", "works", "error")], texts={0: failure})
        shown = "\n".join(said).splitlines()
        self.assertEqual(code, 1)
        self.assertLess(len(shown), 100)
        self.assertLess(max(map(len, shown)), 400)
        self.assertFalse([line for line in shown if line.lstrip().startswith("::set-output") or "##[" in line])

    def test_a_failure_whose_name_has_a_rare_line_break_is_not_lost(self):
        for mark in ("\u2028", "\u2029", "\x85"):
            with self.subTest(mark=ascii(mark)):
                code, said = self.suite([self.KNOWN, ("test/a_test.dart", f"line{mark}break", "error")])
                self.assertEqual(code, 1)
                self.assertIn("2 failing, 1 of them recorded", "\n".join(said))

    def test_a_name_is_never_a_command_to_the_runner_and_never_endless(self):
        code, said = self.suite([("test/a_test.dart", "x\n::stop-commands::t\n" + "y" * 100000, "error")])
        shown = "\n".join(said).splitlines()
        self.assertEqual(code, 1)
        self.assertFalse([line for line in shown if line.startswith("::stop-commands")])
        self.assertLess(max(map(len, shown)), 1100)

    def test_a_reader_that_fails_does_not_end_the_run(self):
        def fails(_):
            raise OSError("in use")
        with unittest.mock.patch.object(baseline.Progress, "files_done", fails):
            code, _ = self.suite([self.KNOWN], wait=0.5, every=0.1)
        self.assertEqual(code, 0)

    def test_a_test_that_fails_after_it_passed_is_red_and_its_text_is_shown(self):
        code, said = self.suite([self.KNOWN, ("test/a_test.dart", "works", "success")], texts={1: "thrown late"})
        text = "\n".join(said)
        self.assertEqual(code, 1)
        self.assertIn("new failure: test/a_test.dart::works", text)
        self.assertIn("thrown late", text)

    def test_a_skipped_test_that_fails_afterwards_is_red(self):
        code, said = self.suite([self.KNOWN, ("test/a_test.dart", "works", "skipped")], texts={1: "thrown late"})
        self.assertEqual(code, 1)
        self.assertIn("new failure: test/a_test.dart::works", "\n".join(said))

    def test_a_test_that_fails_and_passes_when_tried_again_has_passed(self):
        log = Path(run_log(self.dir.name, [("test/a_test.dart", "works", "success")]))
        start, done = '"type": "testStart"', '"type": "testDone"'
        lines = log.read_text(encoding="utf-8").split("\n")
        at = next(index for index, line in enumerate(lines) if done in line)
        self.assertIn(start, lines[at - 1])
        lines.insert(at, json.dumps({"type": "error", "testID": 0, "error": "the first try", "stackTrace": ""}))
        log.write_text("\n".join(lines), encoding="utf-8")
        self.assertEqual(baseline.read_runs([str(log)]), (set(), {"test/a_test.dart::works"}, True))

    def test_many_failures_are_bounded_together(self):
        many = [("test/a_test.dart", f"t{index}", "error") for index in range(3000)]
        _, said = self.suite(many, texts={index: "x\n" * 30 for index in range(3000)})
        self.assertLess(len("\n".join(said).splitlines()), 2000)

    def test_a_suite_that_ends_badly_with_no_failing_test_is_red(self):
        code, said = self.suite([("test/a_test.dart", "works", "success")], code=79)
        self.assertEqual(code, 79)
        self.assertIn("ended with 79", "\n".join(said))

    def test_a_suite_that_writes_no_results_is_red(self):
        for ended in (0, 1):
            with self.subTest(ended=ended):
                self.assertNotEqual(self.suite(None, code=ended)[0], 0)

    def test_a_suite_cut_short_is_red(self):
        code, said = self.suite([("test/a_test.dart", "works", "success")], code=0, done=False)
        self.assertEqual(code, 1)
        self.assertIn("did not finish", "\n".join(said))

    def test_an_output_file_that_cannot_be_written_is_red_before_the_suite_starts(self):
        with self.assertRaises(OSError):
            self.suite([self.KNOWN], output=Path(self.dir.name) / "none" / "suite.txt")
        self.assertFalse((Path(self.dir.name) / "results.json").exists())

    def test_a_line_now_and_then_while_it_runs(self):
        _, said = self.suite([self.KNOWN, ("test/a_test.dart", "works", "success")], wait=1, every=0.2)
        lines = [line for line in said if line.endswith("files done")]
        self.assertGreater(len(lines), 1)
        self.assertRegex(lines[-1], r"^\d+ min: 2 files done$")

    def test_the_command_line_hands_over_the_code(self):
        results, output = str(Path(self.dir.name) / "r.json"), str(Path(self.dir.name) / "o.txt")
        log = run_log(self.dir.name, [("test/a_test.dart", "works", "error")])
        with contextlib.redirect_stdout(io.TextIOWrapper(io.BytesIO(), encoding="utf-8")):
            code = baseline.main(["run", "--results", results, "--output", output, "--baseline", str(self.baseline),
                                  "--", sys.executable, "-c", SUITE, log, results, "3", "1", "0"])
        self.assertEqual(code, 1)


if __name__ == "__main__":
    unittest.main()
