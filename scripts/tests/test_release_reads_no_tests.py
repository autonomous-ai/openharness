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

# No tracked file but the tests themselves, their runner and prose names this path, as a path or a package name in any
# spelling ("scripts.tests", "scripts", "tests", "scripts" + "/tests", scripts/./tests). Plain groups only: git grep -E
# reads the same pattern.
NAMES_TESTS = re.compile(r"""scripts(['"]?\s*[,/\\+.]\s*['"]?)+tests""", re.IGNORECASE)
# The ways a workflow or a script reaches the tests/ folder beside it: by name, as a path part, through a variable, or
# as a package or module name.
READS_TESTS = tuple(re.compile(pattern, re.IGNORECASE | re.MULTILINE) for pattern in (
    r"""with_name\(\s*['"]tests\b""",
    # A path built or resolved from parts, one of them tests.
    r"""(joinpath|path\.join|resolve|URL|sibling)\(.*['"]\.{0,2}[/\\]?tests\b""",
    r"""/\s*['"]tests\b""",
    # A relative path, or one under a variable or an expression, with either separator.
    r"""['"]\.{0,2}[/\\]tests\b""",
    r"""(\$\w+|[)}])[/\\]tests\b""",
    r"""['"]tests['"]""",
    # An import at a line's start or inside a command (python3 -c "import tests.x"), dotted or relative.
    r"""(^|[\s;"'(])(from|import)\s+\.*([\w.]+\s*,\s*)*([\w.]*\.)?tests\b""",
    r"""(^|[\s;"'(])from\s+[\w.]+\s+import\s+\(?\s*(\w+(\s+as\s+\w+)?\s*,\s*)*tests\b""",
    r"""(import_module|__import__|run_module)\(\s*['"]\.*tests\b""",
    r"""(^|\s)-m\s*['"]?tests\b""",
))
# The root scripts/ folder written alone, bare or after ./, ${{ ... }}/, $VAR/, ${VAR}/ or $(...)/.
SCRIPTS_DIR = r"""((\.|\$\{\{[^}]*\}\}|\$\{?\w+\}?|\$\([^)]*\))['"]?[/\\])?scripts"""
# A workflow step that starts in scripts/, where tests/ is a relative path, or that puts scripts/ on PYTHONPATH, where
# tests is a package.
IN_SCRIPTS = re.compile(rf"""(working-directory:\s*|\b(cd|pushd)\s+)['"]?{SCRIPTS_DIR}([/\\'"\s;&|)]|$)"""
                        rf"""|PYTHONPATH['"]?\s*[=:]\s*['"]?([^\s'"]*[:;])?{SCRIPTS_DIR}[/\\]?([:;'"\s]|$)""",
                        re.IGNORECASE | re.MULTILINE)
# What would make ci.yml's run of the tests more than a read-only check: a secret, a write or token permission, or a
# trigger that runs it with the base repository's rights.
PRIVILEGED = re.compile(r"""\bsecrets\b|id-token|:\s*['"]?write\b|pull_request_target|workflow_run""", re.IGNORECASE)

# A line that names scripts/tests/ or "tests" without reading it: (file, the whole line, stripped) -> why. Only a line
# equal to that text is exempt, and the text is in its file once.
NOT_A_READ = {
    ("scripts/ci-plan.py", 'ALSO.update({path: "cross-read-scan" for path in ("scripts/ci-plan.py", '
                           '"scripts/tests/test_ci_plan.py",'): "a path the CI planner matches changes against",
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


def permission_values(path):
    """Each value a workflow's permissions: keys set, inline or in the block under the key; comments left out."""
    lines = [line for line in text(path).splitlines() if line.strip() and not line.lstrip().startswith("#")]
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


class ReleaseReadsNoTestsTests(unittest.TestCase):
    def test_no_file_but_the_tests_their_runner_and_prose_names_scripts_tests(self):
        files = [path for path in naming_tests() if not path.startswith("scripts/tests/") and path != TEST_RUNNER
                 and not path.lower().endswith(".md")]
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
        found = [line for path in files for line in offending_lines(path, (NAMES_TESTS, *READS_TESTS),
                                                                    skip_comments=True)]
        self.assertEqual(found, [], "scripts outside scripts/tests/ may not read from it; move the file under scripts/")

    def test_ci_runs_the_tests_with_no_secret_and_no_write_permission(self):
        # ci.yml may run scripts/tests/ only while that run is read-only: its own top-level permissions, each read or
        # none, so no job inherits the repository's defaults.
        code = "\n".join(line for line in text(TEST_RUNNER).splitlines() if not line.lstrip().startswith("#"))
        self.assertIsNotNone(re.search(r"(?m)^permissions:\s*(\{\}\s*$|\n  \S)", code),
                             f"{TEST_RUNNER} sets no top-level permissions: block")
        self.assertEqual([value for value in permission_values(TEST_RUNNER) if value not in ("read", "none", "{}")],
                         [])
        self.assertEqual(offending_lines(TEST_RUNNER, [PRIVILEGED], skip_comments=True), [])

    def test_each_allowed_line_is_in_its_file_once(self):
        # An entry whose line is gone or repeated would allow a line it was never meant for.
        for (path, line), why in NOT_A_READ.items():
            with self.subTest(path=path, why=why):
                lines = [each.strip() for each in (ROOT / path).read_text(encoding="utf-8").splitlines()]
                self.assertEqual(lines.count(line), 1, "an allowed line was edited, moved or repeated: update its "
                                                       "NOT_A_READ entry to the new line, or remove it")


if __name__ == "__main__":
    unittest.main()
