"""scripts/check-dart-format.py (#5405): a pull request's added or changed Dart files in one app are formatted.

The selection tests run everywhere with a stand-in `dart` that records what it is asked to format. The formatting tests
need the real `dart` on PATH and skip without it (process-checks' runner has none); CI runs the real check itself in
desktop-tests' first shard and in mobile-checks, on every pull request that changes their Dart files."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import textwrap
import unittest

SCRIPTS = Path(__file__).resolve().parents[1]
SCRIPT = SCRIPTS / "check-dart-format.py"
CI = SCRIPTS.parent / ".github/workflows/ci.yml"
DART = shutil.which("dart")
FORMATTED = "void main() {\n  print(1);\n}\n"
UNFORMATTED = "void main(){print(1);}\n"

# Prints a version, records its working folder and arguments as one JSON line, and formats nothing. As dart format does,
# it names each file it would change (here a file named bad*) and exits 1; a file named crash* fails the call.
FAKE_DART = textwrap.dedent("""\
    #!/usr/bin/env python3
    import json, os, sys
    if sys.argv[1:] == ["--version"]:
        print("Dart SDK version: 0.0.0-fake")
        sys.exit(0)
    with open(os.environ["FAKE_DART_CALLS"], "a") as calls:
        calls.write(json.dumps(dict(cwd=os.getcwd(), args=sys.argv[1:])) + "\\n")
    if any(os.path.basename(arg).startswith("crash") for arg in sys.argv[1:]):
        sys.exit(65)
    changed = [arg for arg in sys.argv[1:] if os.path.basename(arg).startswith("bad")]
    print("".join(f"Changed {path}\\n" for path in changed), end="")
    sys.exit(1 if changed else 0)
""")
# What decides how desktop/'s Dart files format: a change to any of them checks every Dart file of the app.
FORMATTER_INPUTS = (".github/workflows/release-desktop.yml", "scripts/check-dart-format.py", "desktop/pubspec.yaml",
                    "desktop/analysis_options.yaml", "desktop/third_party/xterm/pubspec.yaml",
                    "desktop/packages/other/pubspec.yaml", "desktop/lib/sub/analysis_options.yaml")


class Repository:
    """A Git checkout with desktop/ and mobile/ files and the plan job's record of the changed paths."""

    def __init__(self, test):
        self.root = Path(tempfile.mkdtemp())
        test.addCleanup(shutil.rmtree, self.root)
        subprocess.run(["git", "init", "-q"], cwd=self.root, check=True, timeout=60)

    def write(self, path, text):
        (self.root / path).parent.mkdir(parents=True, exist_ok=True)
        (self.root / path).write_text(text)

    def check(self, app, paths, event="pull_request", **env):
        return self.check_plan(app, dict(schema=1, kind="ci-plan", event=event, paths=paths), **env)

    def check_plan(self, app, plan, **env):
        """Runs the check with this plan written to CI_PLAN_PATH; with None, CI_PLAN_PATH is only what env gives."""
        env = {name: value for name, value in os.environ.items() if name != "CI_PLAN_PATH"} | env
        if plan is not None:
            (self.root / ".ci-plan.json").write_text(json.dumps(plan))
            env["CI_PLAN_PATH"] = str(self.root / ".ci-plan.json")
        # CI's checkout tracks every file of the app.
        subprocess.run(["git", "add", "-A"], cwd=self.root, check=True, timeout=60)
        return subprocess.run([sys.executable, "-I", str(SCRIPT), app], cwd=self.root, env=env, capture_output=True,
                              text=True, timeout=120)


class SelectionTests(unittest.TestCase):
    def setUp(self):
        self.repo = Repository(self)
        bin_dir = self.repo.root / ".fake-bin"
        bin_dir.mkdir()
        (bin_dir / "dart").write_text(FAKE_DART)
        (bin_dir / "dart").chmod(0o755)
        self.calls = self.repo.root / ".fake-calls"
        self.env = dict(FAKE_DART_CALLS=str(self.calls), PATH=f"{bin_dir}{os.pathsep}{os.environ.get('PATH', '')}")

    def formatted(self):
        """Each call's working folder (relative to the checkout) and the files it was asked to format."""
        if not self.calls.exists():
            return []
        calls = [json.loads(line) for line in self.calls.read_text().splitlines()]
        return [(os.path.relpath(call["cwd"], self.repo.root.resolve()), call["args"]) for call in calls]

    def test_only_this_apps_added_or_changed_dart_files_are_checked(self):
        for path in ("desktop/lib/a.dart", "desktop/test/a_test.dart", "desktop/lib/a.g.dart", "desktop/lib/web/w.dart",
                     "desktop/test/web/w_test.dart", "desktop/README.md", "mobile/lib/m.dart", "cli/src/x.ts"):
            self.repo.write(path, UNFORMATTED)
        # desktop/lib/gone.dart is deleted: listed among the changed paths, absent from the checkout.
        paths = ["cli/src/x.ts", "desktop/README.md", "desktop/lib/a.dart", "desktop/lib/a.g.dart",
                 "desktop/lib/gone.dart", "desktop/lib/web/w.dart", "desktop/test/a_test.dart",
                 "desktop/test/web/w_test.dart", "mobile/lib/m.dart"]
        run = self.repo.check("desktop", paths, **self.env)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertIn("Dart SDK version: 0.0.0-fake", run.stdout)
        self.assertEqual(self.formatted(), [("desktop", ["format", "--output=none", "--set-exit-if-changed", "--",
                                                         "lib/a.dart", "test/a_test.dart"])])
        self.calls.unlink()
        run = self.repo.check("mobile", paths, **self.env)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual(self.formatted(), [("mobile", ["format", "--output=none", "--set-exit-if-changed", "--",
                                                        "lib/m.dart"])])

    def test_no_changed_dart_file_passes_without_formatting(self):
        self.repo.write("desktop/README.md", "x\n")
        self.repo.write("mobile/lib/m.dart", UNFORMATTED)
        paths = ["desktop/README.md", "desktop/lib/gone.dart", "mobile/lib/m.dart"]
        run = self.repo.check("desktop", paths, **self.env)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertIn("Dart SDK version: 0.0.0-fake", run.stdout)
        self.assertIn("No changed Dart files in desktop/", run.stdout)
        self.assertEqual(self.formatted(), [])

    def test_an_app_it_does_not_know_is_refused(self):
        run = self.repo.check("cli", ["cli/x.dart"], **self.env)
        self.assertEqual(run.returncode, 2, run.stdout + run.stderr)
        self.assertIn("invalid choice: 'cli'", run.stderr)
        self.assertEqual(self.formatted(), [])

    def test_a_formatter_input_change_checks_every_dart_file_of_the_app(self):
        for path in ("desktop/lib/a.dart", "desktop/test/a_test.dart", "desktop/third_party/xterm/lib/x.dart",
                     "desktop/lib/a.g.dart", "desktop/lib/web/w.dart", "desktop/test/web/w_test.dart",
                     "mobile/lib/m.dart"):
            self.repo.write(path, UNFORMATTED)
        for path in FORMATTER_INPUTS:
            with self.subTest(path=path):
                run = self.repo.check("desktop", [path], **self.env)
                self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
                self.assertIn(f"{path} changed: checking every Dart file in desktop/", run.stdout)
                self.assertEqual(self.formatted(), [("desktop", ["format", "--output=none", "--set-exit-if-changed",
                                                                 "--", "lib/a.dart", "test/a_test.dart",
                                                                 "third_party/xterm/lib/x.dart"])])
                self.calls.unlink()
        # The other app's inputs leave this app's unchanged files alone.
        run = self.repo.check("mobile", ["desktop/pubspec.yaml", "desktop/analysis_options.yaml"], **self.env)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertIn("No changed Dart files in mobile/", run.stdout)
        self.assertEqual(self.formatted(), [])

    def test_files_are_formatted_in_bounded_batches(self):
        paths = [f"desktop/lib/f{i:04}.dart" for i in range(1001)]
        for path in paths:
            self.repo.write(path, FORMATTED)
        run = self.repo.check("desktop", paths, **self.env)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        batches = [args[4:] for _, args in self.formatted()]
        self.assertEqual([len(batch) for batch in batches], [500, 500, 1])
        self.assertEqual(sum(batches, []), [path[len("desktop/"):] for path in paths])

    def test_every_batch_runs_and_all_unformatted_files_are_listed(self):
        paths = (["desktop/lib/bad_first.dart"] + [f"desktop/lib/f{i:04}.dart" for i in range(499)]
                 + ["desktop/lib/bad_last.dart"])
        for path in paths:
            self.repo.write(path, UNFORMATTED)
        run = self.repo.check("desktop", paths, **self.env)
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        self.assertEqual(len(self.formatted()), 2)
        self.assertIn("Not formatted (2 of 501):\n  desktop/lib/bad_first.dart\n  desktop/lib/bad_last.dart\n",
                      run.stdout)
        # A batch that fails fails the run, and the other batches' unformatted files are still listed.
        self.calls.unlink()
        paths[0] = "desktop/lib/crash.dart"
        self.repo.write(paths[0], UNFORMATTED)
        run = self.repo.check("desktop", paths, **self.env)
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        self.assertEqual(len(self.formatted()), 2)
        self.assertIn("dart format failed with exit code 65", run.stdout)
        self.assertIn("Not formatted (1 of 501):\n  desktop/lib/bad_last.dart\n", run.stdout)

    def test_a_changed_symlink_is_skipped(self):
        # A link may point outside the app.
        self.repo.write("outside.dart", UNFORMATTED)
        self.repo.write("desktop/lib/a.dart", FORMATTED)
        (self.repo.root / "desktop/lib/link.dart").symlink_to("../../outside.dart")
        run = self.repo.check("desktop", ["desktop/lib/a.dart", "desktop/lib/link.dart"], **self.env)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertIn("desktop/lib/link.dart: skipped (symlink)", run.stdout)
        self.assertEqual(self.formatted(), [("desktop", ["format", "--output=none", "--set-exit-if-changed", "--",
                                                         "lib/a.dart"])])

    def test_a_changed_file_under_a_symlinked_folder_is_skipped(self):
        # A folder replaced by a link: the file's own name is no link, but its folder may point outside the app.
        self.repo.write("elsewhere/x.dart", UNFORMATTED)
        self.repo.write("desktop/lib/a.dart", FORMATTED)
        (self.repo.root / "desktop/lib/d").symlink_to("../../elsewhere")
        run = self.repo.check("desktop", ["desktop/lib/a.dart", "desktop/lib/d/x.dart"], **self.env)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertIn("desktop/lib/d/x.dart: skipped (symlink)", run.stdout)
        self.assertEqual(self.formatted(), [("desktop", ["format", "--output=none", "--set-exit-if-changed", "--",
                                                         "lib/a.dart"])])

    def test_a_run_that_records_no_changed_paths_says_so(self):
        self.repo.write("desktop/lib/bad.dart", UNFORMATTED)
        run = self.repo.check("desktop", [], event="workflow_dispatch", **self.env)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertIn("This run records no changed paths: format not checked.", run.stdout)
        self.assertNotIn("No changed Dart files", run.stdout)
        self.assertEqual(self.formatted(), [])

    def assert_refused_in_one_line(self, run):
        self.assertNotEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertIn("CI_PLAN_PATH", run.stderr)
        self.assertNotIn("Traceback", run.stderr)
        self.assertEqual(len(run.stderr.strip().splitlines()), 1, run.stderr)
        self.assertEqual(self.formatted(), [])

    def test_a_missing_or_wrong_plan_fails_in_one_line(self):
        self.repo.write("desktop/lib/a.dart", FORMATTED)
        self.assert_refused_in_one_line(self.repo.check_plan("desktop", None, **self.env))
        missing = str(self.repo.root / "absent.json")
        run = self.repo.check_plan("desktop", None, CI_PLAN_PATH=missing, **self.env)
        self.assert_refused_in_one_line(run)
        self.assertIn(f"CI_PLAN_PATH {missing}", run.stderr)
        for name, plan in dict(not_json="{", wrong_kind=dict(kind="ci-required", event="pull_request", paths=[]),
                               no_paths=dict(kind="ci-plan", event="pull_request"),
                               paths_not_a_list=dict(kind="ci-plan", event="pull_request", paths="desktop/lib/a.dart"),
                               a_path_not_a_string=dict(kind="ci-plan", event="pull_request", paths=[1]),
                               # The planner records only the events ci.yml runs on: any other fails, never passes.
                               no_event=dict(kind="ci-plan", paths=[]),
                               an_unknown_event=dict(kind="ci-plan", event="push", paths=[])).items():
            with self.subTest(name):
                if isinstance(plan, str):
                    (self.repo.root / "bad-plan.json").write_text(plan)
                    run = self.repo.check_plan("desktop", None, CI_PLAN_PATH=str(self.repo.root / "bad-plan.json"),
                                               **self.env)
                else:
                    run = self.repo.check_plan("desktop", plan, **self.env)
                self.assert_refused_in_one_line(run)


@unittest.skipUnless(DART, "needs dart on PATH; CI runs the real check in desktop-tests and mobile-checks")
class FormattingTests(unittest.TestCase):
    def setUp(self):
        self.repo = Repository(self)

    def test_an_unformatted_changed_file_fails_with_its_name_and_the_fix(self):
        self.repo.write("desktop/lib/good.dart", FORMATTED)
        self.repo.write("desktop/lib/bad.dart", UNFORMATTED)
        run = self.repo.check("desktop", ["desktop/lib/bad.dart", "desktop/lib/good.dart"])
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        self.assertIn("Dart SDK version", run.stdout)
        self.assertIn("desktop/lib/bad.dart", run.stdout)
        self.assertIn("(cd desktop && dart format lib/bad.dart)", run.stdout)
        self.assertEqual((self.repo.root / "desktop/lib/bad.dart").read_text(), UNFORMATTED)  # --output=none

    def test_a_formatter_input_change_fails_on_an_unformatted_file_it_did_not_change(self):
        self.repo.write("desktop/lib/good.dart", FORMATTED)
        self.repo.write("desktop/lib/bad.dart", UNFORMATTED)
        run = self.repo.check("desktop", ["desktop/pubspec.yaml"])
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        self.assertIn("desktop/pubspec.yaml changed: checking every Dart file in desktop/", run.stdout)
        self.assertIn("Not formatted (1 of 2):\n  desktop/lib/bad.dart\n", run.stdout)

    def test_formatted_changed_files_pass(self):
        self.repo.write("mobile/lib/good.dart", FORMATTED)
        run = self.repo.check("mobile", ["mobile/lib/good.dart"])
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertIn("Dart SDK version", run.stdout)

    def test_skipped_files_and_the_other_app_do_not_fail_the_check(self):
        for path in ("desktop/lib/a.g.dart", "desktop/lib/web/w.dart", "desktop/test/web/w_test.dart",
                     "mobile/lib/m.dart"):
            self.repo.write(path, UNFORMATTED)
        self.repo.write("desktop/lib/good.dart", FORMATTED)
        paths = ["desktop/lib/a.g.dart", "desktop/lib/gone.dart", "desktop/lib/good.dart", "desktop/lib/web/w.dart",
                 "desktop/test/web/w_test.dart", "mobile/lib/m.dart"]
        run = self.repo.check("desktop", paths)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)


class WorkflowTests(unittest.TestCase):
    """Each app's existing Flutter job runs the check after its tests, from the plan job's record of the paths: a
    format failure then hides no test result."""

    def setUp(self):
        workflow = CI.read_text()
        self.jobs = dict(re.findall(r"(?m)^  ([\w-]+):\n((?:(?:    .*)?\n)+)", workflow))

    def steps(self, job):
        return re.split(r"(?m)^      - ", self.jobs[job])[1:]

    def index(self, job, text):
        found = [i for i, step in enumerate(self.steps(job)) if text in step]
        self.assertEqual(len(found), 1, f"{job}: one step with {text!r}")
        return found[0]

    def assert_check(self, job, app, after):
        steps = self.steps(job)
        check = self.index(job, f"run: python3 -I scripts/check-dart-format.py {app}\n")
        download = self.index(job, "uses: actions/download-artifact@v4\n")
        self.assertIn("          name: ci-plan\n          path: ${{ runner.temp }}/ci-plan\n", steps[download])
        self.assertIn("          CI_PLAN_PATH: ${{ runner.temp }}/ci-plan/ci-plan.json\n", steps[check])
        for step in after:
            self.assertLess(self.index(job, step), download)
        self.assertLess(download, check)
        return steps[download], steps[check]

    def test_desktop_tests_first_shard_checks_desktop_after_its_tests(self):
        # The composite action runs `flutter pub get` in desktop/.
        steps = self.assert_check("desktop-tests", "desktop", ["uses: ./.github/actions/desktop-flutter\n",
                                                               "name: Run bounded Desktop VM shard\n"])
        for step in steps:
            self.assertIn("if: matrix.shard == 1\n", step)
        # The shard's logs are kept whether the check passes or fails.
        upload = self.index("desktop-tests", "name: Preserve complete test logs and receipts\n")
        self.assertIn("if: ${{ !cancelled() }}\n", self.steps("desktop-tests")[upload])

    def test_mobile_checks_first_shard_checks_mobile_after_its_tests(self):
        steps = self.assert_check("mobile-checks", "mobile", ["run: flutter pub get\n",
                                                              "name: Run mobile test shard\n",
                                                              "flutter test --no-pub test/product_measurement_test.dart\n"])
        for step in steps:
            self.assertIn("if: matrix.shard == 1\n", step)


if __name__ == "__main__":
    unittest.main()
