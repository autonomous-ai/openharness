"""Release workflows and the scripts they run load nothing from scripts/tests/ (#5261).

Only ci.yml runs the tests there, and only while it holds no secret and no write permission. What a release job needs
lives under scripts/, outside scripts/tests/.
"""
import os
from pathlib import Path
import re
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[2]

# The one workflow that runs the scripts/tests suite.
TEST_RUNNER = ".github/workflows/ci.yml"

# No tracked file but the tests themselves, their runner, prose and PATH_TABLES names this path, as a path or a
# package name in these spellings: scripts/tests, scripts\tests, scripts\\tests, scripts.tests, "scripts", "tests",
# "scripts" + "/tests", scripts/./tests. Plain groups only: git grep -E reads the same pattern. Each repeat takes one
# separator and the quotes and spaces before it, which never overlap, so a near miss fails in linear time.
NAMES_TESTS = re.compile(r"""scripts([ '"]*[,/\\+.])+[ '"]*tests""", re.IGNORECASE)
# The ways a workflow or a script reaches the tests/ folder beside it: by name, as a path part, through a variable, or
# as a package or module name.
READS_TESTS = tuple(re.compile(pattern, re.IGNORECASE | re.MULTILINE) for pattern in (
    r"""with_name\(\s*['"]tests\b""",
    # A path built or resolved from parts, one of them tests.
    r"""(joinpath|path\.join|resolve|URL|sibling)\(.*['"]\.{0,2}[/\\]*tests\b""",
    r"""/\s*['"]tests\b""",
    # A relative path, or one under a variable or an expression, with either separator, a backslash escaped or not.
    r"""['"]\.{0,2}[/\\]+tests\b""",
    r"""(\$\w+|[)}])[/\\]+tests\b""",
    r"""['"]tests['"]""",
    # An import at a line's start or inside a command (python3 -c "import tests.x", x; import tests), dotted or
    # relative; after a plain space it is prose.
    r"""(^\s*|[;"'(]\s*)(from|import)\s+\.*([\w.]+\s*,\s*)*([\w.]*\.)?tests\b""",
    r"""(^|[\s;"'(])from\s+[\w.]+\s+import\s+\(?\s*(\w+(\s+as\s+\w+)?\s*,\s*)*tests\b""",
    r"""(import_module|__import__|run_module)\(\s*['"]\.*tests\b""",
    r"""(^|\s)-m\s*['"]?tests\b""",
))
# A scripts/ folder written bare or after ./, ${{ ... }}/, $VAR/, ${VAR}/ or $(...)/: the root's, or one under whatever
# folder the variable or expression holds.
SCRIPTS_DIR = r"""((\.|\$\{\{[^}]*\}\}|\$\{?\w+\}?|\$\([^)]*\))['"]?[/\\])?scripts"""
# A workflow step that starts in scripts/, where tests/ is a relative path, or that puts scripts/ on PYTHONPATH, where
# tests is a package: alone, or before or after other entries, ${{ ... }} or ${PYTHONPATH:+...} ones included.
IN_SCRIPTS = re.compile(rf"""(working-directory:\s*|\b(cd|pushd)\s+)['"]?{SCRIPTS_DIR}([/\\'"\s;&|)]|$)"""
                        rf"""|PYTHONPATH['"]?\s*[=:]\s*['"]?(([^\s'"]*|\$\{{\{{[^}}]*\}}\}})[:;]\}}?)?{SCRIPTS_DIR}"""
                        r"""[/\\]?([:;'"\s$]|$)""",
                        re.IGNORECASE | re.MULTILINE)
# What would make ci.yml's run of the tests more than a read-only check: a secret, a write or token permission, or a
# trigger that runs it with the base repository's rights.
PRIVILEGED = re.compile(r"""\bsecrets\b|id-token|:\s*['"]?write\b|pull_request_target|workflow_run""", re.IGNORECASE)
# A workflow's own top-level permissions: block, empty or with keys under it.
TOP_LEVEL_PERMISSIONS = re.compile(r"^permissions:\s*(\{\}\s*$|\n  \S)", re.MULTILINE)

# A line that names scripts/tests/ or "tests" without reading it: (file, the whole line, stripped) -> why. Only a line
# equal to that text is exempt, and the text is in its file once.
NOT_A_READ = {
    ("scripts/ci-plan.py", 'COMPONENTS = {"cli": "cli", "tests": "cli", "desktop": "desktop", "tui": "tui", '
                           '"backend": "backend",'): "the planner's table of top-level folders and their components",
    ("scripts/record-ci-validation.py", "# The CLI's and the backend's release commands are here for "
                                        "scripts/tests/test_release_contains_last.py,"): "a comment naming a test",
    ("device-app/scripts/test_release_workflow.py", '"""release-device.yml, read from its text as '
                                                    'scripts/tests/test_ci_plan.py reads ci.yml: which jobs run for '
                                                    'which'): "a docstring naming the test it mirrors",
    ("docs/performance/2026-10-03-desktop-vm-runner.json", '"command": "PYTHONPATH=scripts/tests python3 -m unittest '
                                                           'test_desktop_tests test_validate_change -v",'):
        "a recorded command in a measurement report",
}
# A file whose tables, comments and matches name scripts/tests/ as a path, loading nothing from it: path -> why. It is
# exempt from NAMES_TESTS alone; every READS_TESTS pattern still applies to it.
PATH_TABLES = {
    "scripts/ci-plan.py": "the CI planner names the paths it selects checks on; it loads nothing from them",
}


def binary(path):
    """Whether a tracked file holds a NUL byte: no script runs from such a file."""
    file = ROOT / path
    return not file.is_symlink() and file.is_file() and b"\0" in file.read_bytes()


def tracked(*paths):
    """The tracked files under paths but the binary ones, judged by their bytes alone."""
    out = subprocess.check_output(["git", "ls-files", "-z", "--", *paths], cwd=ROOT, text=True)
    return sorted(path for path in out.split("\0") if path and not binary(path))


def naming_tests():
    """The tracked files git grep finds naming scripts/tests/, read as text whatever their attributes say (the whole
    tree takes seconds), and every tracked link, which git grep does not read."""
    grep = subprocess.run(["git", "grep", "-z", "-l", "-a", "-i", "-E", "-e", NAMES_TESTS.pattern], cwd=ROOT,
                          capture_output=True, text=True)
    if grep.returncode > 1:
        raise RuntimeError(grep.stderr)
    links = subprocess.check_output(["git", "ls-files", "-z", "-s"], cwd=ROOT, text=True).split("\0")
    return sorted({*grep.stdout.split("\0"), *(entry.split("\t", 1)[1] for entry in links if entry.startswith("120000 "))}
                  - {""})


def text(path):
    """A file's text; a link's is the path it points to, so a link into scripts/tests/ names it, and so does a link to
    scripts/ or a folder above it, which reaches scripts/tests/ too."""
    file = ROOT / path
    if file.is_symlink():
        target = Path(os.path.realpath(file))
        if (ROOT / "scripts" / "tests").is_relative_to(target):
            return f"{os.path.relpath(target, ROOT)} (holds scripts/tests)"
        return os.path.relpath(target, ROOT)
    return file.read_text(encoding="utf-8", errors="replace") if file.is_file() else ""


def comment_marks(path):
    """What starts a full-line comment in path: # everywhere, // only in JavaScript and TypeScript."""
    return ("#", "//") if path.endswith((".js", ".mjs", ".cjs", ".ts")) else ("#",)


def offending_lines(path, patterns, skip_comments=False):
    found = []
    for number, line in enumerate(text(path).splitlines(), 1):
        if (path, line.strip()) in NOT_A_READ or skip_comments and line.lstrip().startswith(comment_marks(path)):
            continue
        if any(pattern.search(line) for pattern in patterns):
            found.append(f"{path}:{number}: {line.strip()}")
    return found


def script_checks(path):
    """What a script outside scripts/tests/ is checked with: every load form, and NAMES_TESTS unless it is a path
    table."""
    return (*(() if path in PATH_TABLES else (NAMES_TESTS,)), *READS_TESTS)


def permission_values(source):
    """Each value a workflow's permissions: keys set, inline or in the block under the key; comments left out."""
    lines = [line for line in source.splitlines() if line.strip() and not line.lstrip().startswith("#")]
    values = []
    for index, line in enumerate(lines):
        key = re.match(r"(\s*)permissions:\s*(.*)", line)
        if key is None:
            continue
        if key.group(2):
            values.append(key.group(2))
            continue
        for below in lines[index + 1:]:
            if len(below) - len(below.lstrip()) <= len(key.group(1)):
                break
            values.append(below.partition(":")[2])
    return [re.sub(r"\s+#.*", "", value).strip().strip("'\"") for value in values]


def write_permissions(source):
    """The permissions a workflow sets to anything but read or none."""
    return [value for value in permission_values(source) if value not in ("read", "none", "{}")]


def checks():
    """Each pattern and check above by its name, as a function of a line or a workflow's text; READS_TESTS alone is
    any of its patterns."""
    named = {"NAMES_TESTS": NAMES_TESTS.search, "READS_TESTS": lambda line: any(p.search(line) for p in READS_TESTS),
             "IN_SCRIPTS": IN_SCRIPTS.search, "PRIVILEGED": PRIVILEGED.search,
             "TOP_LEVEL_PERMISSIONS": TOP_LEVEL_PERMISSIONS.search, "write_permissions": write_permissions}
    named.update({f"READS_TESTS[{index}]": pattern.search for index, pattern in enumerate(READS_TESTS)})
    return named


# Lines each check must catch, and lines it must leave alone: (check, line, whether it matches).
LINES = (
    ("NAMES_TESTS", "scripts/tests/test_ci_plan.py", True),
    ("NAMES_TESTS", r"scripts\tests", True),
    ("NAMES_TESTS", r'"scripts\\tests"', True),
    ("NAMES_TESTS", "import scripts.tests.helper", True),
    ("NAMES_TESTS", '"scripts", "tests"', True),
    ("NAMES_TESTS", '"scripts" + "/tests"', True),
    ("NAMES_TESTS", "scripts/./tests", True),
    ("NAMES_TESTS", "Scripts/TESTS", True),
    ("NAMES_TESTS", "scripts/build.sh runs the tests", False),
    ("READS_TESTS[0]", 'sys.path.insert(0, str(Path(__file__).with_name("tests")))', True),
    ("READS_TESTS[0]", 'Path(__file__).with_name("tests_old")', False),
    ("READS_TESTS[1]", 'HERE.joinpath("x", "tests")', True),
    ("READS_TESTS[1]", 'path.join(__dirname, "../tests")', True),
    ("READS_TESTS[1]", r'os.path.join(here, "..\\tests")', True),
    ("READS_TESTS[1]", 'path.resolve(here, "./tests")', True),
    ("READS_TESTS[1]", 'new URL("./tests/", import.meta.url)', True),
    ("READS_TESTS[1]", 'here.sibling("tests")', True),
    ("READS_TESTS[2]", 'HERE / "tests"', True),
    ("READS_TESTS[2]", "ROOT / 'tests' / 'x.py'", True),
    ("READS_TESTS[3]", 'sys.path.insert(0, "./tests")', True),
    ("READS_TESTS[3]", '"../tests/helper.py"', True),
    ("READS_TESTS[3]", r'"..\tests"', True),
    ("READS_TESTS[3]", r'"..\\tests"', True),
    ("READS_TESTS[3]", r'".\\tests"', True),
    ("READS_TESTS[4]", '"$HERE/tests"', True),
    ("READS_TESTS[4]", r'"$HERE\\tests"', True),
    ("READS_TESTS[4]", "${SCRIPT_DIR}/tests", True),
    ("READS_TESTS[4]", '$(dirname "$0")/tests', True),
    ("READS_TESTS[5]", 'COMPONENTS = {"tests": "cli"}', True),
    ("READS_TESTS[6]", "from tests import helper", True),
    ("READS_TESTS[6]", "from .tests import helper", True),
    ("READS_TESTS[6]", "import scripts.tests.helper", True),
    ("READS_TESTS[6]", "import os, tests", True),
    ("READS_TESTS[6]", 'python3 -c "import tests.helper"', True),
    ("READS_TESTS[6]", "cd x; import tests", True),
    ("READS_TESTS[7]", "from scripts import tests", True),
    ("READS_TESTS[7]", "from x import (a, tests)", True),
    ("READS_TESTS[7]", "from . import tests", True),
    ("READS_TESTS[8]", 'importlib.import_module("tests.helper")', True),
    ("READS_TESTS[8]", '__import__("tests")', True),
    ("READS_TESTS[8]", 'runpy.run_module("tests.helper")', True),
    ("READS_TESTS[9]", "python3 -m tests.helper", True),
    ("READS_TESTS[9]", "python3 -m unittest discover", False),
    # A path relative to the working directory, and prose, read nothing from beside the script.
    ("READS_TESTS", 'open("tests/x.py")', False),
    ("READS_TESTS", "- name: Collect results from tests", False),
    ("READS_TESTS", "  # Import tests results for the summary", False),
    ("IN_SCRIPTS", "working-directory: scripts", True),
    ("IN_SCRIPTS", "working-directory: ${{ github.workspace }}/scripts", True),
    ("IN_SCRIPTS", "cd ./scripts", True),
    ("IN_SCRIPTS", "pushd scripts", True),
    ("IN_SCRIPTS", 'cd "$GITHUB_WORKSPACE/scripts" && python3 -m unittest', True),
    ("IN_SCRIPTS", "PYTHONPATH=scripts", True),
    ("IN_SCRIPTS", "PYTHONPATH=scripts python3 -m unittest", True),
    ("IN_SCRIPTS", "PYTHONPATH: scripts", True),
    ("IN_SCRIPTS", 'PYTHONPATH="scripts${PYTHONPATH:+:$PYTHONPATH}"', True),
    ("IN_SCRIPTS", 'PYTHONPATH="${PYTHONPATH:+$PYTHONPATH:}scripts"', True),
    ("IN_SCRIPTS", "PYTHONPATH=${{ env.X }}:scripts", True),
    ("IN_SCRIPTS", "working-directory: desktop/scripts", False),
    ("IN_SCRIPTS", "cd desktop/scripts", False),
    ("IN_SCRIPTS", "PYTHONPATH=desktop/scripts", False),
    ("IN_SCRIPTS", "PYTHONPATH=os/tests", False),
    ("PRIVILEGED", "      token: ${{ secrets.X }}", True),
    ("PRIVILEGED", "    secrets: inherit", True),
    ("PRIVILEGED", "  id-token: write", True),
    ("PRIVILEGED", "  contents: write", True),
    ("PRIVILEGED", "  pull_request_target:", True),
    ("PRIVILEGED", "  workflow_run:", True),
    ("PRIVILEGED", "          overwrite: true", False),
    ("PRIVILEGED", "    # A read-only run. No write scope.", False),
    ("PRIVILEGED", "  contents: read", False),
    ("TOP_LEVEL_PERMISSIONS", "permissions: {}", True),
    ("TOP_LEVEL_PERMISSIONS", "permissions:\n  contents: read", True),
    ("TOP_LEVEL_PERMISSIONS", "jobs:\n  a:\n    permissions: {}", False),
    ("write_permissions", "permissions:\n  contents: write", True),
    ("write_permissions", "permissions: write-all", True),
    ("write_permissions", "jobs:\n  a:\n    permissions:\n      id-token: write", True),
    ("write_permissions", "permissions:\n  contents: read  # write later\n  # id-token: write", False),
    ("write_permissions", "permissions: {}", False),
)


class ReleaseReadsNoTestsTests(unittest.TestCase):
    def test_no_file_but_the_tests_their_runner_and_prose_names_scripts_tests(self):
        files = [path for path in naming_tests() if not path.startswith("scripts/tests/") and path != TEST_RUNNER
                 and not path.lower().endswith(".md") and path not in PATH_TABLES]
        self.assertIn("device-app/scripts/test_release_workflow.py", files)
        found = [line for path in files for line in offending_lines(path, [NAMES_TESTS])]
        self.assertEqual(found, [], "only scripts/tests/ and ci.yml may name scripts/tests/; move what these need")

    def test_no_workflow_or_local_action_but_ci_reaches_scripts_tests(self):
        files = [path for path in tracked(".github") if path != TEST_RUNNER]
        self.assertIn(".github/workflows/release-desktop.yml", files)
        found = [line for path in files for line in offending_lines(path, (NAMES_TESTS, *READS_TESTS, IN_SCRIPTS))]
        self.assertEqual(found, [], "only ci.yml may read scripts/tests/; move what these need under scripts/")

    def test_no_script_outside_scripts_tests_reads_from_it(self):
        files = [path for path in tracked("scripts") if not path.startswith("scripts/tests/")]
        self.assertIn("scripts/check-desktop-publication-gcs.py", files)
        # A full-line comment loads nothing; a trailing one is still checked with its line.
        found = [line for path in files for line in offending_lines(path, script_checks(path), skip_comments=True)]
        self.assertEqual(found, [], "scripts outside scripts/tests/ may not read from it; move the file under scripts/")

    def test_a_path_table_is_still_checked_for_loads(self):
        # PATH_TABLES lifts NAMES_TESTS alone: a path still passes there, a load from tests/ still fails.
        checks = script_checks("scripts/ci-plan.py")
        self.assertFalse(any(check.search('if path.startswith("scripts/tests/"):') for check in checks))
        for line in ('sys.path.insert(0, str(Path(__file__).with_name("tests")))', 'HERE / "tests"',
                     "from tests import helper"):
            with self.subTest(line=line):
                self.assertTrue(any(check.search(line) for check in checks))

    def test_ci_runs_the_tests_with_no_secret_and_no_write_permission(self):
        # ci.yml may run scripts/tests/ only while that run is read-only: its own top-level permissions, each read or
        # none, so no job inherits the repository's defaults.
        code = "\n".join(line for line in text(TEST_RUNNER).splitlines() if not line.lstrip().startswith("#"))
        self.assertIsNotNone(TOP_LEVEL_PERMISSIONS.search(code), f"{TEST_RUNNER} sets no top-level permissions: block")
        self.assertEqual(write_permissions(text(TEST_RUNNER)), [])
        # Every line, comments included: a privileged key commented out today is one edit from active.
        self.assertEqual(offending_lines(TEST_RUNNER, [PRIVILEGED]), [])

    def test_each_check_matches_its_lines_and_no_other(self):
        named = checks()
        for name, line, matches in LINES:
            with self.subTest(check=name, line=line):
                self.assertEqual(bool(named[name](line)), matches)
        caught = {name for name, _, matches in LINES if matches}
        self.assertEqual(set(named) - caught, {"READS_TESTS"}, "every check needs a line it must catch")

    def test_names_tests_gives_up_fast_on_a_long_near_miss(self):
        # Its separators and the quotes and spaces around them never overlap, so a near miss takes linear time.
        self.assertIsNone(NAMES_TESTS.search("scripts" + ", " * 40 + "x"))

    def test_each_allowed_line_is_in_its_file_once(self):
        # An entry whose line is gone or repeated would allow a line it was never meant for.
        for (path, line), why in NOT_A_READ.items():
            with self.subTest(path=path, why=why):
                lines = [each.strip() for each in (ROOT / path).read_text(encoding="utf-8").splitlines()]
                self.assertEqual(lines.count(line), 1, "an allowed line was changed, removed from its file, or "
                                                       "repeated: update its NOT_A_READ entry to the new line, or "
                                                       "remove it")


if __name__ == "__main__":
    unittest.main()
