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

# No tracked file but the tests themselves, their runner and prose names this path.
NAMES_TESTS = re.compile(r"scripts[/\\]+tests", re.IGNORECASE)
# The ways a workflow or a script reaches the tests/ folder beside it: by name, as a path part, through a variable, or
# as a package or module name.
READS_TESTS = tuple(re.compile(pattern, re.IGNORECASE | re.MULTILINE) for pattern in (
    r"""with_name\(\s*['"]tests\b""",
    r"""(?:joinpath|path\.join)\(.*['"]tests\b""",
    r"""/\s*['"]tests\b""",
    r"""['"]\.{0,2}/tests\b""",
    r"""(?:\$\w+|[)}])/tests\b""",
    r"""['"]tests['"]""",
    r"""^\s*(?:from|import)\s+\.*(?:[\w.]+\s*,\s*)*tests\b""",
    r"""(?:import_module|__import__)\(\s*['"]\.*tests\b""",
))
# A workflow step that starts in scripts/, where tests/ is a relative path.
IN_SCRIPTS = re.compile(r"""(?:working-directory:\s*|\b(?:cd|pushd)\s+)['"]?(?:\./)?scripts(?:[/\\'"\s;&|)]|$)""",
                        re.IGNORECASE | re.MULTILINE)
# What would make ci.yml's run of the tests more than a read-only check.
PRIVILEGED = re.compile(r"""\bsecrets\b|id-token|:\s*['"]?write\b""", re.IGNORECASE)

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
}


def tracked(*paths):
    """The tracked files under paths but those git reads as binary in the checkout: no script runs from one."""
    out = subprocess.check_output(["git", "ls-files", "-z", "--eol", "--", *paths], cwd=ROOT, text=True)
    entries = (entry.partition("\t") for entry in out.split("\0") if entry)
    return sorted(path for eol, _, path in entries if "w/-text" not in eol.split())


def naming_tests():
    """The tracked text files git grep finds naming scripts/tests/ (reading the whole tree here takes seconds), and
    every tracked link, which git grep does not read."""
    grep = subprocess.run(["git", "grep", "-z", "-l", "-I", "-i", "-E", "-e", NAMES_TESTS.pattern], cwd=ROOT,
                          capture_output=True, text=True)
    if grep.returncode > 1:
        raise RuntimeError(grep.stderr)
    links = subprocess.check_output(["git", "ls-files", "-z", "-s"], cwd=ROOT, text=True).split("\0")
    return sorted({*grep.stdout.split("\0"), *(entry.split("\t", 1)[1] for entry in links if entry.startswith("120000 "))}
                  - {""})


def text(path):
    """A file's text; a link's is the path it points to, so a link into scripts/tests/ names it."""
    file = ROOT / path
    if file.is_symlink():
        return os.path.relpath(os.path.realpath(file), ROOT)
    return file.read_text(encoding="utf-8", errors="replace") if file.is_file() else ""


def offending_lines(path, patterns, skip_comments=False):
    found = []
    for number, line in enumerate(text(path).splitlines(), 1):
        if (path, line.strip()) in NOT_A_READ or skip_comments and line.lstrip().startswith(("#", "//")):
            continue
        if any(pattern.search(line) for pattern in patterns):
            found.append(f"{path}:{number}: {line.strip()}")
    return found


class ReleaseReadsNoTestsTests(unittest.TestCase):
    def test_no_file_but_the_tests_their_runner_and_prose_names_scripts_tests(self):
        files = [path for path in naming_tests() if not path.startswith(("scripts/tests/", "docs/"))
                 and path != TEST_RUNNER and not path.lower().endswith(".md")]
        self.assertIn("device-app/scripts/test_release_workflow.py", files)
        found = [line for path in files for line in offending_lines(path, [NAMES_TESTS])]
        self.assertEqual(found, [], "only scripts/tests/ and ci.yml may name scripts/tests/; move what these need")

    def test_no_workflow_or_local_action_but_ci_reaches_scripts_tests(self):
        files = [path for path in tracked(".github") if path != TEST_RUNNER]
        self.assertIn(".github/workflows/release-desktop.yml", files)
        found = [line for path in files for line in offending_lines(path, (*READS_TESTS, IN_SCRIPTS))]
        self.assertEqual(found, [], "only ci.yml may read scripts/tests/; move what these need under scripts/")

    def test_no_script_outside_scripts_tests_reads_from_it(self):
        files = [path for path in tracked("scripts") if not path.startswith("scripts/tests/")]
        self.assertIn("scripts/check-desktop-publication-gcs.py", files)
        # A full-line comment loads nothing; a trailing one is still checked with its line.
        found = [line for path in files for line in offending_lines(path, READS_TESTS, skip_comments=True)]
        self.assertEqual(found, [], "scripts outside scripts/tests/ may not read from it; move the file under scripts/")

    def test_ci_runs_the_tests_with_no_secret_and_no_write_permission(self):
        # ci.yml may run scripts/tests/ only while that run is read-only.
        self.assertEqual(offending_lines(TEST_RUNNER, [PRIVILEGED]), [])

    def test_each_allowed_line_is_in_its_file_once(self):
        # An entry whose line is gone or repeated would allow a line it was never meant for.
        for (path, line), why in NOT_A_READ.items():
            with self.subTest(path=path, why=why):
                lines = [each.strip() for each in (ROOT / path).read_text(encoding="utf-8").splitlines()]
                self.assertEqual(lines.count(line), 1)


if __name__ == "__main__":
    unittest.main()
