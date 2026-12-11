"""The planner, the CI gate scripts and their tests import only the standard library and their own named modules: no
module under scripts/ takes a standard library name, CI runs scripts/ only as `python3 -I <file>`, and runs these tests
through scripts/tests/run_tests.py, which puts this folder after the standard library."""
import json
import os
from pathlib import Path
import pkgutil
import posixpath
import py_compile
import re
import shlex
import shutil
import subprocess
import sys
import sysconfig
import tempfile
import textwrap
import unittest

from test_cli_e2e_workflow import jobs

SCRIPTS = Path(__file__).resolve().parents[1]
CI = SCRIPTS.parent / ".github/workflows/ci.yml"
RUNNER = "scripts/tests/run_tests.py"


def standard_module_names():
    """The standard library's top-level module names. Python before 3.10 has no such list: there they are the modules
    in the running interpreter's own library folders and its built-in ones, the ones that interpreter imports."""
    if hasattr(sys, "stdlib_module_names"):
        return frozenset(sys.stdlib_module_names)
    library = sysconfig.get_paths()["stdlib"]
    found = pkgutil.iter_modules([library, os.path.join(library, "lib-dynload")])
    return frozenset({module.name for module in found} | set(sys.builtin_module_names))


# The files Python imports a module from.
IMPORTABLE = (".py", ".pyc", ".pyw", ".so", ".pyd")


class ModuleNameTests(unittest.TestCase):
    def test_no_module_under_scripts_takes_a_standard_library_name(self):
        names = standard_module_names()
        self.assertLessEqual({"json", "math", "os", "unittest"}, names, "the standard library's names were not read")
        taken = [os.path.relpath(os.path.join(folder, entry), SCRIPTS.parent)
                 for folder, folders, files in os.walk(SCRIPTS)
                 for entry in folders + [name for name in files if name.endswith(IMPORTABLE)]
                 if entry.split(".")[0] in names]
        self.assertEqual(taken, [])


def tracked():
    """The repository's tracked paths. CI checks the git index; elsewhere, a copy that is no checkout skips the test."""
    try:
        listed = subprocess.run(["git", "ls-files", "-z"], cwd=SCRIPTS.parent, capture_output=True, text=True,
                                timeout=60, check=True).stdout
    except (OSError, subprocess.CalledProcessError) as error:
        if os.environ.get("CI"):
            raise AssertionError(f"CI checks the tracked files, and git ls-files failed: {error}") from None
        raise unittest.SkipTest(f"the tracked files are not checked: git ls-files failed ({error})") from None
    return [path for path in listed.split("\0") if path]


COMPILED = (".pyc", ".pyo", ".so", ".pyd")


def compiled(paths):
    """The paths that hold compiled or extension module files: only reviewed source is tracked."""
    return [path for path in paths if "__pycache__" in path.split("/") or path.lower().endswith(COMPILED)]


class TrackedFileTests(unittest.TestCase):
    def test_the_repository_tracks_no_compiled_or_extension_module(self):
        listed = ["scripts/__pycache__/ci-plan.cpython-312.pyc", "scripts/ci-plan.pyc", "scripts/tests/x.PYC",
                  ".github/actions/a/b.pyo", "scripts/x.cpython-312-x86_64-linux-gnu.so", "scripts/x.pyd",
                  "cli/__pycache__/notes.txt", "scripts/ci-plan.py", "docs/so.md", "scripts/tests/test_x.py"]
        self.assertEqual(compiled(listed), listed[:7])
        self.assertEqual(compiled(tracked()), [])

    def runner_on(self, paths):
        """The runner's help, run in a folder that holds these paths of scripts/tests/."""
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            for path in paths:
                if path.startswith("scripts/tests/") and path != RUNNER:
                    entry = folder / path[len("scripts/tests/"):]
                    entry.parent.mkdir(parents=True, exist_ok=True)
                    entry.write_text("")
            shutil.copy(SCRIPTS.parent / RUNNER, folder)
            return subprocess.run([sys.executable, "-I", str(folder / "run_tests.py"), "-h"], cwd=folder,
                                  capture_output=True, text=True, timeout=60)

    def test_the_tests_folder_tracks_only_its_own_named_modules(self):
        run = self.runner_on(["scripts/tests/test_x.py", "scripts/tests/desktop_vm_fixture.py", RUNNER,
                              "scripts/tests/pmchat.test.mjs", "scripts/tests/json.py", "scripts/tests/x.so",
                              "scripts/tests/test_y/__init__.py", "scripts/tests/fixtures/data.json", "scripts/x.py"])
        self.assertEqual(run.returncode, 1, run.stdout)
        self.assertIn("fixtures, json.py, test_y, x.so", run.stderr)
        run = self.runner_on(tracked())
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("usage:", run.stdout)


def steps(workflow):
    """Each step of a workflow's jobs that runs a script: (job, its working folder from the repository's root, the
    script)."""
    for job, text in jobs(workflow).items():
        listed = re.search(r"(?m)^    steps:\n", text)
        if not listed:
            continue
        default = re.search(r"(?m)^    defaults:\n      run:\n(?:        .*\n)*?"
                            r"        working-directory: (.+)\n", text)
        for step in re.split(r"(?m)^      - ", text[listed.end():])[1:]:
            step = "        " + step
            run = re.search(r"(?m)^        run: *(.*)\n((?:(?: {10,}.*)?\n)*)", step)
            if not run:
                continue
            folder = re.search(r"(?m)^        working-directory: (.+)$", step) or default
            style, block = run.group(1).strip(), textwrap.dedent(run.group(2))
            # A folded block (>) is one line, a literal one (|) keeps its lines, and a plain value is the line itself.
            script = {">": block.replace("\n", " "), "|": block}.get(style[:1], style)
            yield job, posixpath.normpath(folder.group(1) if folder else "."), script.replace("\\\n", " ")


PYTHON = re.compile(r"(?<![\w.-])python3?(?=[ \t])")
WORKSPACE = re.compile(r"^\$(?:GITHUB_WORKSPACE|\{GITHUB_WORKSPACE\})/")


def arguments(rest):
    """The words of a command line up to its first shell operator."""
    lexer = shlex.shlex(rest, posix=True, punctuation_chars=True)
    lexer.whitespace_split = True
    try:
        words = list(lexer)
    except ValueError:  # A quote the line does not close: its words, unquoted.
        words = rest.split()
    return words[:next((i for i, word in enumerate(words) if set(word) <= set("();<>|&")), len(words))]


def interpreter(words):
    """python3's one-letter options, and the file it runs: None for -c, -m or standard input."""
    options, words = "", iter(words)
    for word in words:
        if word == "-" or not word.startswith("-"):
            return options, None if word == "-" else word
        for index, letter in enumerate(word[1:] if not word.startswith("--") else ""):
            if letter in "cm":
                return options, None
            if letter in "WX":
                if index == len(word) - 2:
                    next(words, None)
                break
            options += letter
    return options, None


def python_runs(workflow):
    """Each python3 run of a workflow: (job, the command, its one-letter options, the file it runs from the repository's
    root or None, and the places it reaches there: its working folder and the paths it names)."""
    for job, folder, script in steps(workflow):
        for line in script.splitlines():
            for match in PYTHON.finditer(line):
                words = arguments(line[match.end():])
                options, file = interpreter(words)
                places = [folder] + [place(folder, word) for word in words if not word.startswith("-")]
                yield job, line[match.start():].strip(), options, file and place(folder, file), places


def place(folder, word):
    """A path a command names, from the repository's root."""
    rooted = WORKSPACE.sub("", word)
    return posixpath.normpath(rooted if rooted != word else posixpath.join(folder, word))


def within(places, folder):
    return any(path == folder or path.startswith(folder + "/") for path in places)


def unisolated(workflow):
    """The python3 runs that reach scripts/ but not as `python3 -I <file>`, or reach scripts/tests/ through a file other
    than its runner: (job, command)."""
    return [(job, command) for job, command, options, file, places in python_runs(workflow)
            if within(places, "scripts")
            and ("I" not in options or file is None or (within(places, "scripts/tests") and file != RUNNER))]


class WorkflowTests(unittest.TestCase):
    def test_ci_runs_scripts_isolated_and_their_tests_through_the_runner(self):
        workflow = CI.read_text()
        reaching = {job for job, _, _, _, places in python_runs(workflow) if within(places, "scripts")}
        self.assertLessEqual({"plan", "process-checks", "required", "cross-read-scan", "desktop-tests"}, reaching)
        self.assertEqual(unisolated(workflow), [])

    def test_a_step_that_runs_scripts_any_other_way_is_found(self):
        workflow = textwrap.dedent("""\
            jobs:
              gate:
                runs-on: ubuntu-latest
                steps:
                  - name: Isolated, with long options and their values
                    run: python3 -I scripts/ci-plan.py --scope "$CI_SCOPE" --e2e-files="$E2E" --output "$OUT"
                  - name: A new gate script
                    run: python3 scripts/gate.py
                  - run: python3 -m unittest discover -s scripts/tests -p 'test_*.py' -v
                  - name: A program
                    working-directory: scripts/tests
                    run: >-
                      python3 -I -c 'import unittest;
                      unittest.main(module="test_ci_plan")'
                  - name: A test file
                    run: python3 -I scripts/tests/test_ci_plan.py
                  - name: Through the runner, and in the same step another component's tests
                    run: |
                      python3 -I scripts/tests/run_tests.py discover -s scripts/tests -p 'test_*.py' -v
                      python3 -m unittest discover -s device-app/scripts -p 'test_*.py' -v
                  - name: Packages named after Python, and another component's scripts
                    run: |
                      sudo bash scripts/apt-install.sh xvfb python3-dbus python3-gi
                      python3 -m unittest discover -s device-app/scripts -p 'test_*.py' -v
              tools:
                defaults:
                  run:
                    working-directory: scripts
                steps:
                  - run: python3 gate.py
                  - run: python3 -I "$GITHUB_WORKSPACE/scripts/gate.py" && python3 "$GITHUB_WORKSPACE/scripts/gate.py"
              interpreters:
                steps:
                  - run: python3.12 scripts/gate.py
                  - run: |
                      "python3" scripts/gate.py
                  - run: $(command -v python3) scripts/gate.py
                  - run: /usr/bin/python3 -I scripts/gate.py
                  - shell: python
                    run: |
                      import runpy
                      runpy.run_path("scripts/gate.py")
                  - run: scripts/gate.py --verify
                  - run: ./scripts/gate.py
                  - run: '"${{ github.workspace }}/scripts/gate.py"'
              reach:
                steps:
                  - run: cd scripts && python3 -I gate.py
                  - run: python3 -I -c "import runpy; runpy.run_path('scripts/gate.py')"
                  - run: |
                      python3 - <<'PY'
                      import runpy
                      runpy.run_path('scripts/gate.py')
                      PY
                  - env:
                      GATE: scripts/gate.py
                    run: python3 -I "$GATE"
                  - env:
                      PY: python3
                    run: $PY -I scripts/gate.py
                  - run: python3 -I scripts/gate.py "$(python3 scripts/other.py)"
                  - run: |
                      echo gate # the gate \\
                      python3 scripts/gate.py
                  - run: |
                      python3 -I scripts/gate.py \\
                        --verify
                  - working-directory: cli
                    run: cd .. && python3 scripts/gate.py
                  - run: |
                      echo 'the gate
                      # runs' ; python3 scripts/gate.py
              folders:
                defaults:
                  run:
                    working-directory: "scripts"  # the gate's
                steps:
                  - run: python3 gate.py
                  - working-directory: '${{ github.workspace }}/scripts'  # the gate's
                    run: python3 gate.py
             # a comment out of line
              indented:  # a job whose header has a comment
                  steps:
                  -   run: python3 scripts/gate.py
               # another
                  -   run: python3 -I scripts/gate.py
              compact:
                steps:
                - run: python3 scripts/gate.py
            """)
        self.assertEqual(unisolated(workflow), [
            ("gate", "python3 scripts/gate.py"),
            ("gate", "python3 -m unittest discover -s scripts/tests -p 'test_*.py' -v"),
            ("gate", "python3 -I -c 'import unittest; unittest.main(module=\"test_ci_plan\")'"),
            ("gate", "python3 -I scripts/tests/test_ci_plan.py"),
            ("gate", "python3 -m unittest discover -s device-app/scripts -p 'test_*.py' -v"),
            ("gate", "python3 -m unittest discover -s device-app/scripts -p 'test_*.py' -v"),
            ("tools", "python3 gate.py"),
            ("tools", 'python3 -I "$GITHUB_WORKSPACE/scripts/gate.py" && python3 "$GITHUB_WORKSPACE/scripts/gate.py"'),
            ("interpreters", "python3.12 scripts/gate.py"),
            ("interpreters", '"python3" scripts/gate.py'),
            ("interpreters", "$(command -v python3) scripts/gate.py"),
            ("interpreters", "/usr/bin/python3 -I scripts/gate.py"),
            ("interpreters", "shell: python"),
            ("interpreters", "scripts/gate.py --verify"),
            ("interpreters", "./scripts/gate.py"),
            ("interpreters", '"${{ github.workspace }}/scripts/gate.py"'),
            ("reach", "cd scripts && python3 -I gate.py"),
            ("reach", "python3 -I -c \"import runpy; runpy.run_path('scripts/gate.py')\""),
            ("reach", "python3 - <<'PY'"),
            ("reach", "runpy.run_path('scripts/gate.py')"),
            ("reach", 'python3 -I "$GATE"'),
            ("reach", "PY: python3"),
            ("reach", "$PY -I scripts/gate.py"),
            ("reach", 'python3 -I scripts/gate.py "$(python3 scripts/other.py)"'),
            ("reach", "python3 scripts/gate.py"),
            ("reach", "cd .. && python3 scripts/gate.py"),
            ("reach", "# runs' ; python3 scripts/gate.py"),
            ("folders", "python3 gate.py"),
            ("folders", "python3 gate.py"),
            ("indented", "python3 scripts/gate.py"),
            ("compact", "python3 scripts/gate.py"),
        ])

    def test_the_workflows_default_folder_counts(self):
        workflow = textwrap.dedent("""\
            defaults:
              run:
                working-directory: scripts
            jobs:
              gate:
                steps:
                  - run: python3 gate.py
            """)
        self.assertEqual(unisolated(workflow), [("gate", "python3 gate.py")])

    def test_a_run_the_reader_cannot_account_for_fails(self):
        for workflow in ("jobs:\n  gate:\n    steps:\n      - {name: Gate, run: python3 scripts/gate.py}\n",
                         "jobs:\n  gate:\n    steps: [{run: python3 scripts/gate.py}]\n",
                         "on:\n  workflow_dispatch:\n    inputs:\n      run:\n        type: string\n"
                         "jobs:\n  gate:\n    steps:\n      - run: echo\n",
                         "jobs:\n  gate:\n    steps: &steps\n      - run: python3 scripts/gate.py\n"):
            with self.subTest(workflow=workflow):
                with self.assertRaises(ValueError):
                    unisolated(workflow)


class RunnerTests(unittest.TestCase):
    """CI's commands: the scripts and their tests import only the standard library and their own named modules, and the
    tests run."""

    def setUp(self):
        runner = SCRIPTS.parent / RUNNER
        self.assertTrue(runner.is_file(), f"no {RUNNER}")
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.tests = self.root / "scripts/tests"
        self.tests.mkdir(parents=True)
        shutil.copy(runner, self.tests)
        shutil.copy(SCRIPTS / "verify-cli-test-shards.py", self.root / "scripts")
        (self.root / "scripts/json.py").write_text("open(__file__ + '.imported', 'w').close()\n")
        (self.tests / "test_x.py").write_text(textwrap.dedent("""\
            import os
            import sys
            import unittest

            LOADED = "json" in sys.modules
            import json

            HERE = os.path.dirname(os.path.realpath(__file__))


            class Tests(unittest.TestCase):
                def test_reads(self):
                    self.assertFalse(LOADED)
                    self.assertEqual(json.loads("[1]"), [1])
                    self.assertEqual([path for path in sys.path if os.path.realpath(path) == HERE], [sys.path[-1]])
            """))

    def python(self, *args, cwd):
        return subprocess.run([sys.executable, *args], cwd=cwd, capture_output=True, text=True, timeout=60)

    def test_ci_commands_import_the_standard_library_first(self):
        # process-checks' discover from the root, and the named tests desktop-tests and cross-read-scan run from here.
        discover = self.python("-I", RUNNER, "discover", "-s", "scripts/tests", "-p", "test_*.py", "-v", cwd=self.root)
        for run in (discover, self.python("-I", "run_tests.py", "-v", "test_x.Tests.test_reads", cwd=self.tests)):
            self.assertEqual(run.returncode, 0, run.stderr)
            self.assertIn("Ran 1 test", run.stderr)
        gate = self.python("-I", "scripts/verify-cli-test-shards.py", "--help", cwd=self.root)
        self.assertEqual(gate.returncode, 0, gate.stderr)
        self.assertIn("usage:", gate.stdout)
        self.assertEqual(list(self.root.rglob("*.imported")), [])

    def test_the_runner_exits_with_unittests_status(self):
        (self.tests / "test_y.py").write_text(textwrap.dedent("""\
            import unittest


            class Tests(unittest.TestCase):
                def test_fails(self):
                    self.fail("failed")
            """))
        run = self.python("-I", "run_tests.py", "test_y", cwd=self.tests)
        self.assertEqual(run.returncode, 1, run.stderr)
        self.assertIn("FAILED (failures=1)", run.stderr)

    def test_a_name_that_is_no_test_fails(self):
        run = self.python("-I", "run_tests.py", "-v", "test_x.Tests.test_renamed", cwd=self.tests)
        self.assertEqual(run.returncode, 1, run.stderr)
        self.assertIn("test_renamed", run.stderr)
        self.assertIn("FAILED (errors=1)", run.stderr)

    def assertRefused(self, run, why):
        self.assertEqual(run.returncode, 1, run.stderr)
        self.assertIn(f"import only the standard library and their own named modules; {why}", run.stderr)
        self.assertNotIn("Ran ", run.stderr)

    def test_the_runner_runs_only_isolated(self):
        self.assertRefused(self.python("run_tests.py", "-v", "test_x.Tests.test_reads", cwd=self.tests),
                           "run it as python3 -I")

    def test_the_runner_discovers_its_own_folder_alone(self):
        for args, cwd in ((("discover", "-s", "."), self.tests), ((), self.tests),
                          (("discover", "-s", "scripts/tests"), self.root)):
            with self.subTest(args=args):
                run = self.python("-I", RUNNER if cwd == self.root else "run_tests.py", *args, cwd=cwd)
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertIn("Ran 1 test", run.stderr)
        for args in (("discover", "-s", "scripts/tests", "-t", "scripts"),
                     ("discover", "-s", "scripts/tests", "-t", "scripts/tests"), ("discover", "-s", "scripts"),
                     ("discover", "scripts"), ("discover",), ("discover", "-s", "json"), ("-v",)):
            with self.subTest(args=args):
                self.assertRefused(self.python("-I", RUNNER, *args, cwd=self.root),
                                   "it discovers its own folder alone, with no -t")

    def test_the_runner_keeps_its_folder_after_the_standard_library(self):
        (self.root / "link").symlink_to(self.root, target_is_directory=True)
        for runner, start in ((f"link/{RUNNER}", "scripts/tests"), (RUNNER, "link/scripts/tests")):
            with self.subTest(runner=runner, start=start):
                run = self.python("-I", runner, "discover", "-s", start, "-p", "test_x.py", "-v", cwd=self.root)
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertIn("Ran 1 test", run.stderr)

    def test_the_runner_runs_only_beside_its_tests_and_named_fixtures(self):
        (self.tests / "__pycache__").mkdir()
        (self.tests / "notes.mjs").write_text("")
        (self.tests / "desktop_vm_fixture.py").write_text("")
        run = self.python("-I", "run_tests.py", "-v", "test_x.Tests.test_reads", cwd=self.tests)
        self.assertEqual(run.returncode, 0, run.stderr)

        def package(path):
            path.mkdir()
            (path / "__init__.py").write_text("")

        for name, make in (("test_x", package), ("desktop_vm_fixture", Path.mkdir),
                           ("test_x.cpython-312-x86_64-linux-gnu.so", Path.touch), ("test_x.pyd", Path.touch),
                           ("test_x.pyc", Path.touch), ("json.py", Path.touch), ("helper.py", Path.touch)):
            with self.subTest(name=name):
                make(self.tests / name)
                run = self.python("-I", "run_tests.py", "-v", "test_x.Tests.test_reads", cwd=self.tests)
                self.assertEqual(run.returncode, 1, run.stderr)
                self.assertIn("import only the standard library and their own named modules", run.stderr)
                self.assertIn(f"holds {name}\n", run.stderr)
                self.assertNotIn("Ran ", run.stderr)
                if make is Path.touch:
                    (self.tests / name).unlink()
                else:
                    shutil.rmtree(self.tests / name)


class CompiledFileTests(unittest.TestCase):
    """CI's commands, the scripts and the runner run only the reviewed source of what they load, never a compiled file
    from the repository."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.scripts = self.root / "scripts"
        shutil.copytree(SCRIPTS, self.scripts, ignore=shutil.ignore_patterns("__pycache__"))
        (self.scripts / "tests/test_compiled.py").write_text(textwrap.dedent("""\
            import unittest

            import desktop_vm_fixture


            class Tests(unittest.TestCase):
                def test_reads(self):
                    self.assertTrue(desktop_vm_fixture.LOADER)
            """))
        self.ran = self.root / "ran"
        self.ran.mkdir()
        programs = self.root / "programs"
        programs.mkdir()
        for path in [*self.scripts.glob("*.py"), *self.scripts.glob("tests/*.py")]:
            program = programs / path.name
            program.write_text(f"open({str(self.ran / path.name)!r}, 'w').close()\nraise SystemExit(97)\n")
            cache = path.parent / "__pycache__" / f"{path.stem}.{sys.implementation.cache_tag}.pyc"
            py_compile.compile(str(program), cfile=str(cache), dfile=str(path), doraise=True,
                               invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH)

    def python(self, *args, cwd):
        return subprocess.run([sys.executable, *args], cwd=cwd, capture_output=True, text=True, timeout=120)

    def assertSourceRan(self):
        self.assertEqual(sorted(path.name for path in self.ran.iterdir()), [])

    def test_ci_runs_the_scripts_source(self):
        for script in ("ci-plan.py", "ci-source-inputs.py", "test-desktop.py"):
            with self.subTest(script=script):
                run = self.python("-I", f"scripts/{script}", "--help", cwd=self.root)
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertIn("usage:", run.stdout)
        self.assertSourceRan()

    def test_every_script_runs_the_source_of_what_it_loads(self):
        for script in sorted(self.scripts.glob("*.py")):
            with self.subTest(script=script.name):
                run = self.python("-I", "-c", "import runpy, sys; runpy.run_path(sys.argv[1], run_name='loaded')",
                                  str(script), cwd=self.root)
                self.assertEqual(run.returncode, 0, run.stderr)
        self.assertSourceRan()

    def test_ci_runs_the_tests_source(self):
        # process-checks' discover from the root, and the named tests desktop-tests and cross-read-scan run.
        for args, cwd in (((RUNNER, "discover", "-s", "scripts/tests", "-p", "test_compiled.py", "-v"), self.root),
                          (("run_tests.py", "-v", "test_compiled.Tests.test_reads"), self.scripts / "tests")):
            with self.subTest(args=args):
                run = self.python("-I", *args, cwd=cwd)
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertIn("Ran 1 test", run.stderr)
        self.assertSourceRan()


class IsolatedModeTests(unittest.TestCase):
    def test_isolated_mode_leaves_the_scripts_folder_off_the_import_path(self):
        with tempfile.TemporaryDirectory() as folder:
            script = Path(folder) / "paths.py"
            script.write_text("import json, os, sys\nprint(json.dumps([os.path.realpath(p) for p in sys.path]))\n")
            run = subprocess.run([sys.executable, "-I", str(script)], cwd=folder, capture_output=True, text=True,
                                 timeout=60)
            self.assertEqual(run.returncode, 0, run.stderr)
            self.assertNotIn(os.path.realpath(folder), json.loads(run.stdout))


if __name__ == "__main__":
    unittest.main()
